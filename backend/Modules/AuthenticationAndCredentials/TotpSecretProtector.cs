using System.Security.Cryptography;
using System.Text;
using Backend.Modules.AuthenticationAndCredentials.Jwt;
using Microsoft.Extensions.Options;

namespace Backend.Modules.AuthenticationAndCredentials;

/// <summary>
/// Encrypts TOTP shared secrets at rest (SEC-06). Ciphertext is bound to the owning user id,
/// so a blob copied into another user's row never decrypts.
/// </summary>
public interface ITotpSecretProtector
{
    /// <summary>Returns "v1:" + base64(nonce[12] || tag[16] || ciphertext).</summary>
    string Protect(Guid userId, ReadOnlySpan<byte> secret);

    /// <summary>Decrypts and authenticates; throws <see cref="CryptographicException"/> on any tamper or wrong user.</summary>
    byte[] Unprotect(Guid userId, string protectedPayload);

    /// <summary>Non-throwing <see cref="Unprotect"/>; never exposes why decryption failed.</summary>
    bool TryUnprotect(Guid userId, string? protectedPayload, out byte[] secret);
}

/// <summary>
/// AES-256-GCM (NIST SP 800-38D) with a fresh 96-bit CSPRNG nonce per encryption, a 128-bit tag and
/// the user id as associated data. The key is derived with HKDF-SHA-256 (RFC 5869) from
/// MfaSettings:TotpEncryptionKey, falling back to JwtSettings:SecretKey, under a dedicated info label
/// so it is cryptographically separate from the JWT signing key.
/// </summary>
public sealed class TotpSecretProtector : ITotpSecretProtector
{
    public const string PayloadPrefix = "v1:";
    public const string KeyDerivationInfo = "STARS-MFA-TOTP-AES256GCM-V1";
    public const int MinMasterKeyLength = 32;

    private const int KeySize = 32;
    private const int NonceSize = 12;
    private const int TagSize = 16;

    private static readonly byte[] KeyDerivationSalt = Encoding.UTF8.GetBytes("STARS-MFA-TOTP-HKDF-SALT-V1");
    private static readonly byte[] KeyDerivationInfoBytes = Encoding.UTF8.GetBytes(KeyDerivationInfo);

    private readonly byte[] _key;

    public TotpSecretProtector(IOptions<MfaSettings> mfaSettings, IOptions<JwtSettings> jwtSettings)
        : this(ResolveMasterKey(mfaSettings.Value, jwtSettings.Value))
    {
    }

    public TotpSecretProtector(string masterKey)
    {
        if (string.IsNullOrWhiteSpace(masterKey) || masterKey.Length < MinMasterKeyLength)
        {
            throw new InvalidOperationException(
                $"CRITICAL: the TOTP encryption master key must be at least {MinMasterKeyLength} characters.");
        }

        var masterKeyBytes = Encoding.UTF8.GetBytes(masterKey);
        try
        {
            _key = DeriveKey(masterKeyBytes);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(masterKeyBytes);
        }
    }

    /// <summary>HKDF-SHA-256 → 256-bit AES key. Public so tests can prove domain separation.</summary>
    public static byte[] DeriveKey(byte[] masterKeyBytes) =>
        HKDF.DeriveKey(HashAlgorithmName.SHA256, masterKeyBytes, KeySize, KeyDerivationSalt, KeyDerivationInfoBytes);

    private static string ResolveMasterKey(MfaSettings mfa, JwtSettings jwt) =>
        string.IsNullOrWhiteSpace(mfa.TotpEncryptionKey) ? jwt.SecretKey : mfa.TotpEncryptionKey;

    public string Protect(Guid userId, ReadOnlySpan<byte> secret)
    {
        if (secret.IsEmpty) throw new ArgumentException("Secret is required.", nameof(secret));

        var payload = new byte[NonceSize + TagSize + secret.Length];
        var nonce = payload.AsSpan(0, NonceSize);
        var tag = payload.AsSpan(NonceSize, TagSize);
        var ciphertext = payload.AsSpan(NonceSize + TagSize);

        RandomNumberGenerator.Fill(nonce);
        Span<byte> aad = stackalloc byte[16];
        userId.TryWriteBytes(aad);

        using (var aes = new AesGcm(_key, TagSize))
        {
            aes.Encrypt(nonce, secret, ciphertext, tag, aad);
        }

        return PayloadPrefix + Convert.ToBase64String(payload);
    }

    public byte[] Unprotect(Guid userId, string protectedPayload)
    {
        if (string.IsNullOrEmpty(protectedPayload) || !protectedPayload.StartsWith(PayloadPrefix, StringComparison.Ordinal))
        {
            throw new CryptographicException("Unsupported TOTP secret payload.");
        }

        byte[] payload;
        try
        {
            payload = Convert.FromBase64String(protectedPayload[PayloadPrefix.Length..]);
        }
        catch (FormatException)
        {
            throw new CryptographicException("Malformed TOTP secret payload.");
        }

        if (payload.Length <= NonceSize + TagSize)
        {
            throw new CryptographicException("Malformed TOTP secret payload.");
        }

        var nonce = payload.AsSpan(0, NonceSize);
        var tag = payload.AsSpan(NonceSize, TagSize);
        var ciphertext = payload.AsSpan(NonceSize + TagSize);
        var plaintext = new byte[ciphertext.Length];

        Span<byte> aad = stackalloc byte[16];
        userId.TryWriteBytes(aad);

        try
        {
            using var aes = new AesGcm(_key, TagSize);
            aes.Decrypt(nonce, ciphertext, tag, plaintext, aad);
            return plaintext;
        }
        catch (CryptographicException)
        {
            CryptographicOperations.ZeroMemory(plaintext);
            throw new CryptographicException("TOTP secret could not be authenticated.");
        }
    }

    public bool TryUnprotect(Guid userId, string? protectedPayload, out byte[] secret)
    {
        try
        {
            secret = Unprotect(userId, protectedPayload ?? string.Empty);
            return true;
        }
        catch (CryptographicException)
        {
            secret = Array.Empty<byte>();
            return false;
        }
    }
}
