using Backend.Modules.Email;
using Xunit;

namespace Backend.Tests.Email;

/// <summary>EC-10 (SEC-18): a logged queue item must never expose a token or temporary password.</summary>
public class EmailQueueItemSecretHygieneTests
{
    [Fact]
    public void WelcomeItem_ToString_ContainsNoTemporaryPassword()
    {
        var item = EmailQueueItem.CreateWelcome("a@example.com", "Ana", "EMP-1", "Zx9!SecretPw#4567");

        var text = item.ToString();

        Assert.DoesNotContain("Zx9!SecretPw#4567", text);
        Assert.Contains("a@example.com", text);
    }

    [Fact]
    public void VerificationItem_ToString_ContainsNoToken()
    {
        var item = EmailQueueItem.CreateVerification("a@example.com", "Ana", "raw-token-abc123", "https://x.example/verify-email");

        var text = item.ToString();

        Assert.DoesNotContain("raw-token-abc123", text);
    }
}
