using System.Buffers.Text;
using System.Security.Cryptography;
using System.Text;
using Backend.Modules.Utilities;

namespace Backend.Modules.AuthenticationAndCredentials;

/// <summary>A freshly generated trusted-device token. <see cref="CookieValue"/> and <see cref="Validator"/> are secrets: never log them (SEC-18).</summary>
public readonly record struct TrustedDeviceToken(string Selector, string Validator, string ValidatorHash, string CookieValue);

/// <summary>One "{selector}.{validator}" entry of the multi-account cookie jar. <see cref="Validator"/> and <see cref="RawToken"/> are secrets: never log them (SEC-18).</summary>
public readonly record struct ParsedTrustedDeviceToken(string Selector, string Validator, string RawToken);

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

    // ---- Multi-account cookie jar ----
    // Several accounts can trust the same browser. Their tokens share the one HttpOnly cookie as
    // "{S1}.{V1}~{S2}.{V2}~...", oldest first and most recently used last. '~' (0x7E) is a valid unquoted
    // cookie-octet (IETF RFC 6265 §4.1.1) outside the Base64Url alphabet (RFC 4648 §5) and distinct from '.',
    // so a legacy single-token cookie is simply a jar of one and no value needs percent-encoding.

    /// <summary>Separates the tokens of different accounts inside the cookie value.</summary>
    public const char JarSeparator = '~';

    /// <summary>
    /// Splits the cookie into its valid tokens, oldest first. Every segment gets the strict
    /// <see cref="TryParseCookieValue"/> check; anything else (including empty segments) sets
    /// <paramref name="hasMalformed"/> and is dropped. A selector seen twice keeps its newest (last) occurrence,
    /// and only the newest <paramref name="maxTokens"/> tokens are kept. No regex; O(n) in the cookie length.
    /// </summary>
    public static List<ParsedTrustedDeviceToken> ParseCookieJar(string? rawCookie, int maxTokens, out bool hasMalformed)
    {
        hasMalformed = false;
        if (string.IsNullOrEmpty(rawCookie))
            return new List<ParsedTrustedDeviceToken>();

        var segments = new List<ParsedTrustedDeviceToken>();
        var remaining = rawCookie.AsSpan();
        while (true)
        {
            var separatorIndex = remaining.IndexOf(JarSeparator);
            var segment = separatorIndex < 0 ? remaining : remaining[..separatorIndex];

            // The length check needs no allocation, so oversized junk costs nothing; a valid segment's own
            // string is reused as its raw token instead of being rebuilt
            string raw;
            if (segment.Length == CookieValueLength
                && TryParseCookieValue(raw = segment.ToString(), out var selector, out var validator))
                segments.Add(new ParsedTrustedDeviceToken(selector, validator, raw));
            else
                hasMalformed = true;

            if (separatorIndex < 0)
                break;
            remaining = remaining[(separatorIndex + 1)..];
        }

        // Walk from the newest end: the first occurrence of a selector wins, and the walk stops at the cap
        var cap = Math.Max(1, maxTokens);
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var kept = new List<ParsedTrustedDeviceToken>(Math.Min(segments.Count, cap));
        for (var i = segments.Count - 1; i >= 0 && kept.Count < cap; i--)
        {
            if (seen.Add(segments[i].Selector))
                kept.Add(segments[i]);
        }

        kept.Reverse();
        return kept;
    }

    /// <summary>Joins the newest <paramref name="maxTokens"/> entries with <see cref="JarSeparator"/>; null when there are none.</summary>
    public static string? FormatCookieJar(IReadOnlyList<ParsedTrustedDeviceToken> entries, int maxTokens)
    {
        if (entries.Count == 0)
            return null;

        var skip = Math.Max(0, entries.Count - Math.Max(1, maxTokens));
        return entries.Count - skip == 1
            ? entries[^1].RawToken
            : string.Join(JarSeparator, entries.Skip(skip).Select(e => e.RawToken));
    }

    /// <summary>
    /// Adds <paramref name="newCookieValue"/> as the most recently used token. Any entry with the same selector
    /// and every selector in <paramref name="selectorsToRemove"/> is dropped first; past <paramref name="maxTokens"/>
    /// the oldest entries are evicted. Other accounts' tokens are kept in their order.
    /// </summary>
    public static string UpsertToken(
        string? rawCookie, string newCookieValue, int maxTokens, IReadOnlySet<string>? selectorsToRemove = null)
    {
        if (!TryParseCookieValue(newCookieValue, out var newSelector, out var newValidator))
            throw new ArgumentException("The new token must be a valid \"{selector}.{validator}\" value.", nameof(newCookieValue));

        var entries = ParseCookieJar(rawCookie, maxTokens, out _);
        entries.RemoveAll(e => e.Selector == newSelector || (selectorsToRemove?.Contains(e.Selector) ?? false));
        entries.Add(new ParsedTrustedDeviceToken(newSelector, newValidator, newCookieValue));
        return FormatCookieJar(entries, maxTokens)!;
    }

    /// <summary>Drops <paramref name="selectorsToRemove"/> from the jar and returns what is left; null when nothing is left.</summary>
    public static string? RemoveSelectors(string? rawCookie, IReadOnlySet<string> selectorsToRemove, int maxTokens)
    {
        var entries = ParseCookieJar(rawCookie, maxTokens, out _);
        entries.RemoveAll(e => selectorsToRemove.Contains(e.Selector));
        return FormatCookieJar(entries, maxTokens);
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
