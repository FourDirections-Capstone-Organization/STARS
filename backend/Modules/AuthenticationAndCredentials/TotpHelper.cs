using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;

namespace Backend.Modules.AuthenticationAndCredentials;

/// <summary>Outcome of checking a TOTP code against the ±skew window.</summary>
public enum TotpVerificationResult
{
    /// <summary>The code matched a time step newer than the last accepted one.</summary>
    Valid,

    /// <summary>The code matched no time step in the window (or was malformed).</summary>
    Invalid,

    /// <summary>The code matched only time steps already used (RFC 6238 §5.2 replay).</summary>
    Replayed
}

/// <summary>
/// Pure .NET implementation of RFC 6238 TOTP (on top of RFC 4226 HOTP) and RFC 4648 Base32,
/// using the Google Authenticator defaults: HMAC-SHA-1, 6 digits, 30-second steps, T0 = 0.
/// Never logs secrets, codes or otpauth URIs (SEC-18).
/// </summary>
public static class TotpHelper
{
    public const int DefaultDigits = 6;
    public const int DefaultPeriodSeconds = 30;
    public const int DefaultSecretBytes = 20; // 160 bits, RFC 4226 §4 R6 recommendation
    public const int MinSecretBytes = 16;     // 128 bits, RFC 4226 §4 R6 minimum
    public const int MaxSecretBytes = 64;
    public const int MinDigits = 6;
    public const int MaxDigits = 8;

    private const string Base32Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

    private static readonly int[] PowersOfTen = { 1, 10, 100, 1_000, 10_000, 100_000, 1_000_000, 10_000_000, 100_000_000 };

    /// <summary>Generates a CSPRNG shared secret (default 20 bytes / 160 bits).</summary>
    public static byte[] GenerateSecret(int byteCount = DefaultSecretBytes)
    {
        if (byteCount < MinSecretBytes || byteCount > MaxSecretBytes)
        {
            throw new ArgumentOutOfRangeException(nameof(byteCount), $"Secret length must be {MinSecretBytes}..{MaxSecretBytes} bytes.");
        }

        return RandomNumberGenerator.GetBytes(byteCount);
    }

    /// <summary>RFC 4648 §6 Base32, unpadded (the form authenticator apps expect).</summary>
    public static string ToBase32(ReadOnlySpan<byte> data)
    {
        if (data.IsEmpty) return string.Empty;

        var output = new StringBuilder((data.Length * 8 + 4) / 5);
        int buffer = 0;
        int bitsLeft = 0;

        foreach (var b in data)
        {
            buffer = (buffer << 8) | b;
            bitsLeft += 8;
            while (bitsLeft >= 5)
            {
                output.Append(Base32Alphabet[(buffer >> (bitsLeft - 5)) & 0x1F]);
                bitsLeft -= 5;
            }
        }

        if (bitsLeft > 0)
        {
            output.Append(Base32Alphabet[(buffer << (5 - bitsLeft)) & 0x1F]);
        }

        return output.ToString();
    }

    /// <summary>
    /// Decodes RFC 4648 Base32. Case-insensitive; ignores spaces, hyphens and trailing '=' padding
    /// so manually grouped keys ("JBSW Y3DP ...") round-trip. Throws <see cref="FormatException"/>
    /// on any other character.
    /// </summary>
    public static byte[] FromBase32(string input)
    {
        ArgumentNullException.ThrowIfNull(input);

        var bytes = new List<byte>(input.Length * 5 / 8);
        int buffer = 0;
        int bitsLeft = 0;
        bool paddingSeen = false;

        foreach (var raw in input)
        {
            if (raw == ' ' || raw == '-') continue;
            if (raw == '=') { paddingSeen = true; continue; }
            if (paddingSeen) throw new FormatException("Invalid Base32 string: data after padding.");

            var c = char.ToUpperInvariant(raw);
            int value;
            if (c >= 'A' && c <= 'Z') value = c - 'A';
            else if (c >= '2' && c <= '7') value = c - '2' + 26;
            else throw new FormatException("Invalid Base32 character.");

            buffer = (buffer << 5) | value;
            bitsLeft += 5;
            if (bitsLeft >= 8)
            {
                bytes.Add((byte)((buffer >> (bitsLeft - 8)) & 0xFF));
                bitsLeft -= 8;
            }
        }

        return bytes.ToArray();
    }

    /// <summary>RFC 6238 §4: T = floor((unixTime - T0) / X) with T0 = 0.</summary>
    public static long GetTimeStep(DateTime utcNow, int periodSeconds = DefaultPeriodSeconds)
    {
        if (periodSeconds <= 0) throw new ArgumentOutOfRangeException(nameof(periodSeconds));

        var unixSeconds = new DateTimeOffset(DateTime.SpecifyKind(utcNow, DateTimeKind.Utc)).ToUnixTimeSeconds();
        var step = unixSeconds / periodSeconds;
        if (unixSeconds < 0 && unixSeconds % periodSeconds != 0) step--; // floor, not truncate
        return step;
    }

    /// <summary>HMAC-SHA-1 over the big-endian counter with RFC 4226 §5.3 dynamic truncation.</summary>
    public static string ComputeTotpCode(ReadOnlySpan<byte> secret, long timeStep, int digits = DefaultDigits)
    {
        ValidateDigits(digits);
        Span<byte> code = stackalloc byte[MaxDigits];
        WriteCode(secret, timeStep, digits, code);
        return Encoding.ASCII.GetString(code[..digits]);
    }

    /// <summary>
    /// Checks <paramref name="code"/> against steps T - skew .. T + skew in constant time per step.
    /// Returns true only for <see cref="TotpVerificationResult.Valid"/>.
    /// </summary>
    public static bool TryVerifyTotp(
        ReadOnlySpan<byte> secret,
        string? code,
        DateTime utcNow,
        int periodSeconds,
        int skewSteps,
        long? lastUsedTimeStep,
        out long matchedTimeStep,
        int digits = DefaultDigits)
    {
        return VerifyTotp(secret, code, utcNow, periodSeconds, skewSteps, lastUsedTimeStep, out matchedTimeStep, digits)
            == TotpVerificationResult.Valid;
    }

    /// <summary>
    /// Same check as <see cref="TryVerifyTotp"/>, but distinguishes a replayed code (one that matches
    /// only a step &lt;= <paramref name="lastUsedTimeStep"/>) from a wrong one. Every step in the window
    /// is always evaluated so timing does not reveal which step matched.
    /// </summary>
    public static TotpVerificationResult VerifyTotp(
        ReadOnlySpan<byte> secret,
        string? code,
        DateTime utcNow,
        int periodSeconds,
        int skewSteps,
        long? lastUsedTimeStep,
        out long matchedTimeStep,
        int digits = DefaultDigits)
    {
        matchedTimeStep = -1;
        ValidateDigits(digits);
        if (skewSteps < 0) throw new ArgumentOutOfRangeException(nameof(skewSteps));
        if (secret.IsEmpty) return TotpVerificationResult.Invalid;

        Span<byte> submitted = stackalloc byte[MaxDigits];
        if (!TryNormalizeCode(code, digits, submitted)) return TotpVerificationResult.Invalid;

        var currentStep = GetTimeStep(utcNow, periodSeconds);
        long bestNewStep = -1;
        bool anyMatch = false;
        Span<byte> candidate = stackalloc byte[MaxDigits];

        for (long step = currentStep - skewSteps; step <= currentStep + skewSteps; step++)
        {
            if (step < 0) continue;

            WriteCode(secret, step, digits, candidate);
            bool match = CryptographicOperations.FixedTimeEquals(candidate[..digits], submitted[..digits]);
            if (!match) continue;

            anyMatch = true;
            if ((!lastUsedTimeStep.HasValue || step > lastUsedTimeStep.Value) && step > bestNewStep)
            {
                bestNewStep = step;
            }
        }

        CryptographicOperations.ZeroMemory(candidate);

        if (bestNewStep >= 0)
        {
            matchedTimeStep = bestNewStep;
            return TotpVerificationResult.Valid;
        }

        return anyMatch ? TotpVerificationResult.Replayed : TotpVerificationResult.Invalid;
    }

    /// <summary>
    /// Builds a Google Authenticator Key URI:
    /// otpauth://totp/{issuer}:{account}?secret=...&amp;issuer=...&amp;algorithm=SHA1&amp;digits=6&amp;period=30
    /// </summary>
    public static string BuildOtpAuthUri(
        string issuer,
        string accountLabel,
        string base32Secret,
        int digits = DefaultDigits,
        int periodSeconds = DefaultPeriodSeconds)
    {
        if (string.IsNullOrWhiteSpace(issuer) || issuer.Contains(':'))
            throw new ArgumentException("Issuer must be non-empty and must not contain ':'.", nameof(issuer));
        if (string.IsNullOrWhiteSpace(accountLabel) || accountLabel.Contains(':'))
            throw new ArgumentException("Account label must be non-empty and must not contain ':'.", nameof(accountLabel));
        if (string.IsNullOrWhiteSpace(base32Secret))
            throw new ArgumentException("Secret is required.", nameof(base32Secret));
        ValidateDigits(digits);
        if (periodSeconds <= 0) throw new ArgumentOutOfRangeException(nameof(periodSeconds));

        var encodedIssuer = Uri.EscapeDataString(issuer.Trim());
        var encodedAccount = Uri.EscapeDataString(accountLabel.Trim());
        var secret = base32Secret.Replace(" ", string.Empty).TrimEnd('=').ToUpperInvariant();

        return $"otpauth://totp/{encodedIssuer}:{encodedAccount}" +
               $"?secret={secret}&issuer={encodedIssuer}&algorithm=SHA1&digits={digits}&period={periodSeconds}";
    }

    private static void WriteCode(ReadOnlySpan<byte> secret, long counter, int digits, Span<byte> destination)
    {
        Span<byte> counterBytes = stackalloc byte[8];
        BinaryPrimitives.WriteInt64BigEndian(counterBytes, counter);

        Span<byte> hash = stackalloc byte[HMACSHA1.HashSizeInBytes];
        HMACSHA1.HashData(secret, counterBytes, hash);

        int offset = hash[^1] & 0x0F;
        int binary = ((hash[offset] & 0x7F) << 24)
                     | (hash[offset + 1] << 16)
                     | (hash[offset + 2] << 8)
                     | hash[offset + 3];
        CryptographicOperations.ZeroMemory(hash);

        int otp = binary % PowersOfTen[digits];
        for (int i = digits - 1; i >= 0; i--)
        {
            destination[i] = (byte)('0' + otp % 10);
            otp /= 10;
        }
    }

    /// <summary>Accepts exactly <paramref name="digits"/> ASCII digits, ignoring spaces (e.g. "123 456").</summary>
    private static bool TryNormalizeCode(string? code, int digits, Span<byte> destination)
    {
        if (string.IsNullOrEmpty(code)) return false;

        int count = 0;
        foreach (var c in code)
        {
            if (c == ' ') continue;
            if (c < '0' || c > '9' || count >= digits) return false;
            destination[count++] = (byte)c;
        }

        return count == digits;
    }

    private static void ValidateDigits(int digits)
    {
        if (digits < MinDigits || digits > MaxDigits)
            throw new ArgumentOutOfRangeException(nameof(digits), $"Digits must be {MinDigits}..{MaxDigits}.");
    }
}
