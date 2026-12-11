using System.ComponentModel.DataAnnotations;

namespace Backend.Models.DTOs;

/// <summary>Identifier-first login: the Employee ID, username or email typed on the Unified Login page.</summary>
public class DiscoverSystemsRequestDTO
{
    [Required]
    [MaxLength(100)]
    public string Identifier { get; set; } = string.Empty;
}

/// <summary>
/// Systems that hold an account for an identifier. Carries no PII: no name, email, role or account state.
/// </summary>
public class DiscoverSystemsResponseDTO
{
    public string NormalizedIdentifier { get; set; } = string.Empty;

    /// <summary>Ordered STARS, DMS, FOMS.</summary>
    public List<DiscoveredSystemDTO> Systems { get; set; } = new();

    /// <summary>True when STARS holds the account, so at least one system authenticates through STARS.</summary>
    public bool HasCentralAccount { get; set; }

    /// <summary>True when a DMS or FOMS check failed or timed out; the list may then be incomplete.</summary>
    public bool Degraded { get; set; }
}

public class DiscoveredSystemDTO
{
    /// <summary>STARS, DMS or FOMS.</summary>
    public string Key { get; set; } = string.Empty;

    public string FullName { get; set; } = string.Empty;

    /// <summary>
    /// The system that checks the password: STARS for a STARS-provisioned account (MFA, lockout and onboarding
    /// apply), DMS or FOMS for an account that exists only in that system.
    /// </summary>
    public string AuthProvider { get; set; } = string.Empty;
}
