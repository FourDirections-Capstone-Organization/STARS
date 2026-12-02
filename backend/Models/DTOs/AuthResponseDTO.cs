using Backend.Models.Enums;

namespace Backend.Models.DTOs;

public class AuthResponseDTO
{
    public string AccessToken { get; set; } = string.Empty;
    public string RefreshToken { get; set; } = string.Empty;
    public Guid UserId { get; set; }
    public string EmployeeNumber { get; set; } = string.Empty;
    public string Email { get; set; } = string.Empty;
    public string FirstName { get; set; } = string.Empty;
    public string? MiddleName { get; set; }
    public string LastName { get; set; } = string.Empty;
    public string? Suffix { get; set; }
    public string? ContactNumber { get; set; }
    public string FullName { get; set; } = string.Empty;
    public UserRole Role { get; set; }
    public bool IsPasswordChanged { get; set; }
    public bool IsEmailVerified { get; set; }
    public bool HasAcceptedTerms { get; set; }
    public string? TermsVersionAccepted { get; set; }
    public DateTime ExpiresAt { get; set; }
    public DateTime RefreshTokenExpiresAt { get; set; }
    public string AllowedSystems { get; set; } = "STARS";

    // Multi-Session & Device Login Approval (backward-compatible optional fields)
    public bool RequiresApproval { get; set; }
    public Guid? ApprovalRequestId { get; set; }
    public string? ApprovalToken { get; set; }
    public DateTime? ApprovalExpiresAt { get; set; }
    public Guid? SessionId { get; set; }
}