using System.Globalization;
using System.Text.RegularExpressions;

namespace Backend.Modules.UserAccountManagement;

/// <summary>
/// Canonical STARS Employee ID format: a 3-letter uppercase prefix, a hyphen and a 1-based, zero-padded
/// sequence of at least 3 digits (EMP-001, MGR-012, CRD-1000). Identifiers are canonicalized to uppercase on
/// both registration and lookup (RFC 8265 IdentifierClass); legacy IDs such as "0000" or "MGR001" stay valid
/// for login but are never generated.
/// </summary>
public static partial class EmployeeNumberHelper
{
    public const string DefaultPrefix = "EMP";

    [GeneratedRegex("^[A-Z]{3}$", RegexOptions.CultureInvariant)]
    public static partial Regex PrefixRegex();

    [GeneratedRegex("^[A-Z]{3}-([0-9]{3,})$", RegexOptions.CultureInvariant)]
    public static partial Regex StructuredIdRegex();

    /// <summary>Trims and uppercases an Employee ID. Returns an empty string for null or blank input.</summary>
    public static string NormalizeEmployeeNumber(string? raw) =>
        string.IsNullOrWhiteSpace(raw) ? string.Empty : raw.Trim().ToUpperInvariant();

    /// <summary>
    /// Normalizes a prefix to 3 uppercase ASCII letters. Null or blank input means <see cref="DefaultPrefix"/>.
    /// Returns false when the value is not exactly 3 letters A-Z.
    /// </summary>
    public static bool TryNormalizePrefix(string? raw, out string prefix)
    {
        prefix = string.IsNullOrWhiteSpace(raw) ? DefaultPrefix : raw.Trim().ToUpperInvariant();
        return PrefixRegex().IsMatch(prefix);
    }

    /// <summary>True for a structured ID whose sequence is 1 or more (EMP-000 is rejected).</summary>
    public static bool IsValidNewEmployeeNumber(string? employeeNumber)
    {
        if (string.IsNullOrEmpty(employeeNumber))
            return false;

        var match = StructuredIdRegex().Match(employeeNumber);
        return match.Success && TryParseSequence(match.Groups[1].Value, out _);
    }

    /// <summary>Extracts the positive sequence of <paramref name="employeeNumber"/> when it belongs to <paramref name="prefix"/>.</summary>
    public static bool TryParsePrefixSequence(string? employeeNumber, string prefix, out int sequence)
    {
        sequence = 0;
        if (string.IsNullOrEmpty(employeeNumber))
            return false;

        var match = StructuredIdRegex().Match(employeeNumber.Trim().ToUpperInvariant());
        return match.Success
            && employeeNumber.Trim().StartsWith(prefix + "-", StringComparison.OrdinalIgnoreCase)
            && TryParseSequence(match.Groups[1].Value, out sequence);
    }

    /// <summary>Formats an ID as PREFIX-NNN, padding the sequence to at least 3 digits.</summary>
    public static string Format(string prefix, int sequence) =>
        $"{prefix}-{sequence.ToString("D3", CultureInfo.InvariantCulture)}";

    private static bool TryParseSequence(string digits, out int sequence) =>
        int.TryParse(digits, NumberStyles.None, CultureInfo.InvariantCulture, out sequence) && sequence >= 1;
}
