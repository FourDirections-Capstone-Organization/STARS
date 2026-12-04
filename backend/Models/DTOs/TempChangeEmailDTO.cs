using System.ComponentModel.DataAnnotations;

namespace Backend.Models.DTOs;

// [TEMPORARY - FOR TESTING ONLY - REMOVE BEFORE PRODUCTION]
/// <summary>
/// Temporary DTO for changing a verified account's email address (e.g., to a fake email)
/// without resetting IsEmailVerified, freeing up the real email for testing.
/// </summary>
public class TempChangeEmailDTO
{
    [Required(ErrorMessage = "New email address is required.")]
    [EmailAddress(ErrorMessage = "Please enter a valid email address.")]
    [MaxLength(100, ErrorMessage = "Email address cannot exceed 100 characters.")]
    public string NewEmail { get; set; } = string.Empty;
}
