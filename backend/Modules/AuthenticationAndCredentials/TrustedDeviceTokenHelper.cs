using System.Buffers.Text;
using System.Security.Cryptography;
using System.Text;
using Backend.Modules.Utilities;

namespace Backend.Modules.AuthenticationAndCredentials;

/// <summary>A freshly generated trusted-device token. <see cref="CookieValue"/> and <see cref="Validator"/> are secrets: never log them (SEC-18).</summary>
public readonly record struct TrustedDeviceToken(string Selector, string Validator, string ValidatorHash, string CookieValue);

/// <summary>
/// Split-token (selector/validator) generation, parsing and verification for trusted-device cookies.
/// Selector: 16 CSPRNG bytes (128 bits), validator: 32 CSPRNG bytes (256 bits), both unpadded Base64Url
/// (OWASP ASVS v4.0.3 §3.2.1). Only SHA-256(validator) is stored and it is compared in constant time.
/// </summary>
public static class TrustedDeviceTokenHelper
{
    public const int SelectorBytes = 16;
    public const int ValidatorBytes = 32;

    /// <summary>Unpadded Base64Url length of 16 bytes.</summary>
    public const int SelectorLength = 22;

    /// <summary>Unpadded Base64Url length of 32 bytes.</summary>
    public const int ValidatorLength = 43;

    public const char Separator = '.';

    /// <summary>"{selector}.{validator}" = 22 + 1 + 43 characters.</summary>
    public const int CookieValueLength = SelectorLength + 1 + ValidatorLength;

    public static TrustedDeviceToken GenerateToken()
    {
        return Compose(NewBase64UrlSecret(SelectorBytes));
    }

    /// <summary>Keeps the selector (and so the database row) and issues a new validator for rotation on use.</summary>
    public static TrustedDeviceToken GenerateRotatedValidator(string existingSelector)
    {
        if (!IsBase64UrlOfLength(existingSelector, SelectorLength))
            throw new ArgumentException("Selector must be a 22-character Base64Url string.", nameof(existingSelector));

        return Compose(existingSelector);
    }

    /// <summary>
    /// Strict syntactic check: exact length, the separator at index 22 and Base64Url characters only.
    /// Runs before any cache or database lookup so malformed or tampered cookies cost nothing.
    /// </summary>
    public static bool TryParseCookieValue(string? rawCookie, out string selector, out string validator)
    {
        selector = string.Empty;
        validator = string.Empty;

        if (rawCookie is null || rawCookie.Length != CookieValueLength || rawCookie[SelectorLength] != Separator)
            return false;

        var span = rawCookie.AsSpan();
        if (!IsBase64UrlChars(span[..SelectorLength]) || !IsBase64UrlChars(span[(SelectorLength + 1)..]))
            return false;

        selector = rawCookie[..SelectorLength];
        validator = rawCookie[(SelectorLength + 1)..];
        return true;
    }

    /// <summary>SHA-256 hex of the validator, the only form ever persisted.</summary>
    public static string HashValidator(string validator) => TokenHasher.HashToken(validator);

    /// <summary>Constant-time comparison of SHA-256(validator) with the stored hash.</summary>
    public static bool ValidatorMatches(string? validator, string? storedValidatorHash)
    {
        if (string.IsNullOrEmpty(validator) || string.IsNullOrEmpty(storedValidatorHash))
            return false;

        var computed = Encoding.ASCII.GetBytes(HashValidator(validator));
        var stored = Encoding.ASCII.GetBytes(storedValidatorHash.ToUpperInvariant());
        return CryptographicOperations.FixedTimeEquals(computed, stored);
    }

    private static TrustedDeviceToken Compose(string selector)
    {
        var validator = NewBase64UrlSecret(ValidatorBytes);
        return new TrustedDeviceToken(selector, validator, HashValidator(validator), $"{selector}{Separator}{validator}");
    }

    private static string NewBase64UrlSecret(int byteCount)
    {
        Span<byte> bytes = stackalloc byte[byteCount];
        RandomNumberGenerator.Fill(bytes);
        var encoded = Base64Url.EncodeToString(bytes);
        CryptographicOperations.ZeroMemory(bytes);
        return encoded;
    }

    private static bool IsBase64UrlOfLength(string? value, int length) =>
        value is not null && value.Length == length && IsBase64UrlChars(value);

    private static bool IsBase64UrlChars(ReadOnlySpan<char> value)
    {
        foreach (var c in value)
        {
            if (!(char.IsAsciiLetterOrDigit(c) || c == '-' || c == '_'))
                return false;
        }

        return true;
    }
}
