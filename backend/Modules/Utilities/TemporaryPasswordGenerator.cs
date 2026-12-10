using System.Security.Cryptography;

namespace Backend.Modules.Utilities;

/// <summary>
/// Generates temporary passwords with the OS CSPRNG (CWE-338 / CA5394). Each password has at least one
/// character of every class PasswordValidator, DMS and FOMS require, drawn from an alphabet without the
/// look-alike characters 0/O and 1/l/I. 16 characters from the 63-character alphabet give about 95.6 bits.
/// The returned string must never be logged (SEC-18 / CWE-532).
/// </summary>
public static class TemporaryPasswordGenerator
{
    public const int DefaultLength = 16;

    private const string Upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
    private const string Lower = "abcdefghjkmnpqrstuvwxyz";
    private const string Digits = "23456789";
    private const string Special = "!@#$%^&*";
    private const string AllChars = Upper + Lower + Digits + Special;

    /// <summary>How long an issued temporary password stays valid for its first login.</summary>
    public static readonly TimeSpan Lifetime = TimeSpan.FromHours(24);

    public static string Generate(int length = DefaultLength)
    {
        if (length < PasswordValidator.MIN_LENGTH || length > 128)
            throw new ArgumentOutOfRangeException(nameof(length), length,
                $"Temporary password length must be between {PasswordValidator.MIN_LENGTH} and 128.");

        Span<char> buffer = stackalloc char[length];

        buffer[0] = Upper[RandomNumberGenerator.GetInt32(Upper.Length)];
        buffer[1] = Lower[RandomNumberGenerator.GetInt32(Lower.Length)];
        buffer[2] = Digits[RandomNumberGenerator.GetInt32(Digits.Length)];
        buffer[3] = Special[RandomNumberGenerator.GetInt32(Special.Length)];

        for (var i = 4; i < length; i++)
            buffer[i] = AllChars[RandomNumberGenerator.GetInt32(AllChars.Length)];

        // Unbiased in-place Fisher-Yates so the guaranteed characters do not sit at fixed positions
        RandomNumberGenerator.Shuffle(buffer);

        var password = new string(buffer);
        buffer.Clear();
        return password;
    }
}
