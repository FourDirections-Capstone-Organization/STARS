using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.AuthenticationAndCredentials;
using Backend.Modules.DmsIntegration;
using Backend.Modules.Email;
using Backend.Modules.FomsIntegration;
using Backend.Modules.TaskManagement;
using Backend.Modules.UserAccountManagement;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using Xunit;

namespace Backend.Tests.UserAccountManagement;

public class UserRegistrationEmailTests
{
    private static AppDbContext CreateInMemoryDb()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"stars_reg_email_{Guid.NewGuid()}")
            .Options;
        return new AppDbContext(options);
    }

    private static (UserService service, EmailBackgroundQueue queue, Mock<IEmailService> emailMock) CreateService(
        AppDbContext db,
        bool smtpConfigured = true,
        string? configuredFrontendUrl = null)
    {
        var emailMock = new Mock<IEmailService>();
        emailMock.SetupGet(e => e.IsConfigured).Returns(smtpConfigured);

        var auditMock = new Mock<IAuditLogService>();
        var dmsMock = new Mock<IDmsIntegrationService>();
        var fomsMock = new Mock<IFomsIntegrationService>();
        var queue = new EmailBackgroundQueue();

        var configDict = new Dictionary<string, string?>();
        if (configuredFrontendUrl != null)
            configDict["AppSettings:FrontendUrl"] = configuredFrontendUrl;

        var config = new ConfigurationBuilder()
            .AddInMemoryCollection(configDict)
            .Build();

        var evService = new EmailVerificationService(
            db,
            emailMock.Object,
            auditMock.Object,
            NullLogger<EmailVerificationService>.Instance,
            queue);

        var service = new UserService(
            db,
            emailMock.Object,
            evService,
            auditMock.Object,
            dmsMock.Object,
            fomsMock.Object,
            config,
            NullLogger<UserService>.Instance,
            null,
            queue);

        return (service, queue, emailMock);
    }

    [Fact]
    public async System.Threading.Tasks.Task RegisterAsync_EnqueuesVerificationAndWelcomeEmails_WithSingleSave()
    {
        using var db = CreateInMemoryDb();
        var (service, queue, _) = CreateService(db, smtpConfigured: true);

        var dto = new RegisterUserDTO
        {
            EmployeeNumber = "EMP-9001",
            Email = "newuser@example.com",
            FirstName = "Jane",
            LastName = "Doe",
            Role = UserRole.Coordinator
        };

        var result = await service.RegisterAsync(dto, "https://custom-frontend.example.com/");

        Assert.True(result.IsSuccess);
        var user = await db.Users.FirstOrDefaultAsync(u => u.EmployeeNumber == "EMP-9001");
        Assert.NotNull(user);
        Assert.False(string.IsNullOrWhiteSpace(user!.EmailVerificationToken));
        Assert.NotNull(user.EmailVerificationTokenExpiry);

        Assert.True(queue.TryDequeue(out var first));
        Assert.True(queue.TryDequeue(out var second));
        Assert.Equal(EmailJobKind.EmailVerification, first!.Kind);
        Assert.Equal("https://custom-frontend.example.com/verify-email", first.UrlOrEmployeeNumber);
        Assert.Equal(EmailJobKind.WelcomeCredentials, second!.Kind);
        Assert.Equal("EMP-9001", second.UrlOrEmployeeNumber);
    }

    [Fact]
    public async System.Threading.Tasks.Task RegisterAsync_WhenSmtpNotConfigured_AddsNonFatalNotice()
    {
        using var db = CreateInMemoryDb();
        var (service, _, _) = CreateService(db, smtpConfigured: false);

        var dto = new RegisterUserDTO
        {
            EmployeeNumber = "EMP-9002",
            Email = "nosmtp@example.com",
            FirstName = "John",
            LastName = "Smith",
            Role = UserRole.Coordinator
        };

        var result = await service.RegisterAsync(dto);

        Assert.True(result.IsSuccess);
        Assert.Contains("SMTP is not configured", result.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async System.Threading.Tasks.Task ResendVerificationAsync_EnqueuesEmail_AndPreservesAntiEnumeration()
    {
        using var db = CreateInMemoryDb();
        var emailMock = new Mock<IEmailService>();
        emailMock.SetupGet(e => e.IsConfigured).Returns(true);
        var auditMock = new Mock<IAuditLogService>();
        var queue = new EmailBackgroundQueue();

        var evService = new EmailVerificationService(
            db,
            emailMock.Object,
            auditMock.Object,
            NullLogger<EmailVerificationService>.Instance,
            queue);

        var unknownResult = await evService.ResendVerificationAsync(null, "missing@example.com", "https://stars-two-chi.vercel.app/verify-email", null);
        Assert.True(unknownResult.IsSuccess);
        Assert.False(queue.TryDequeue(out _));

        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "EMP-9003",
            Email = "verifyme@example.com",
            FirstName = "Alice",
            LastName = "Test",
            Role = UserRole.Coordinator,
            IsEmailVerified = false,
            IsDeactivated = false
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var knownResult = await evService.ResendVerificationAsync(null, "verifyme@example.com", "https://stars-two-chi.vercel.app/verify-email", null);
        Assert.True(knownResult.IsSuccess);
        Assert.Equal(unknownResult.Message, knownResult.Message);
        Assert.True(queue.TryDequeue(out var queued));
        Assert.Equal(EmailJobKind.EmailVerification, queued!.Kind);
    }

    [Fact]
    public async System.Threading.Tasks.Task ResendLoginCredentialsAsync_RotatesPassword_RevokesSession_EnqueuesEmail_AndEnforcesCooldown()
    {
        using var db = CreateInMemoryDb();
        var (service, queue, _) = CreateService(db, smtpConfigured: true);

        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "EMP-9004",
            Email = "creds@example.com",
            FirstName = "Bob",
            LastName = "Builder",
            Role = UserRole.Coordinator,
            PasswordHash = "old-hash",
            IsPasswordChanged = true,
            RefreshToken = "active-refresh",
            RefreshTokenExpiry = DateTime.UtcNow.AddDays(1),
            IsDeactivated = false
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var result = await service.ResendLoginCredentialsAsync(user.Id, Guid.NewGuid());
        Assert.True(result.IsSuccess);

        var updated = await db.Users.FindAsync(user.Id);
        Assert.NotNull(updated);
        Assert.NotEqual("old-hash", updated!.PasswordHash);
        Assert.False(updated.IsPasswordChanged);
        Assert.Null(updated.RefreshToken);
        Assert.Null(updated.RefreshTokenExpiry);

        Assert.True(queue.TryDequeue(out var queued));
        Assert.Equal(EmailJobKind.WelcomeCredentials, queued!.Kind);
        Assert.Equal("EMP-9004", queued.UrlOrEmployeeNumber);

        var cooldownResult = await service.ResendLoginCredentialsAsync(user.Id, Guid.NewGuid());
        Assert.False(cooldownResult.IsSuccess);
        Assert.Contains("wait", cooldownResult.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async System.Threading.Tasks.Task AdminResendVerificationAsync_RejectsVerifiedOrUnconfiguredSmtp_AndEnqueuesForUnverified()
    {
        using var db = CreateInMemoryDb();
        var auditMock = new Mock<IAuditLogService>();

        var verifiedUser = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "EMP-9005",
            Email = "verified@example.com",
            FirstName = "Verified",
            LastName = "User",
            Role = UserRole.Coordinator,
            IsEmailVerified = true,
            IsDeactivated = false
        };
        var unverifiedUser = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "EMP-9006",
            Email = "unverified@example.com",
            FirstName = "Unverified",
            LastName = "User",
            Role = UserRole.Coordinator,
            IsEmailVerified = false,
            IsDeactivated = false
        };
        db.Users.AddRange(verifiedUser, unverifiedUser);
        await db.SaveChangesAsync();

        var unconfiguredEmail = new Mock<IEmailService>();
        unconfiguredEmail.SetupGet(e => e.IsConfigured).Returns(false);
        var queue = new EmailBackgroundQueue();
        var evUnconfigured = new EmailVerificationService(
            db, unconfiguredEmail.Object, auditMock.Object, NullLogger<EmailVerificationService>.Instance, queue);

        var verifiedResult = await evUnconfigured.AdminResendVerificationAsync(verifiedUser.Id, "https://stars-two-chi.vercel.app/verify-email");
        Assert.False(verifiedResult.IsSuccess);
        Assert.Contains("already verified", verifiedResult.Message, StringComparison.OrdinalIgnoreCase);
        Assert.False(queue.TryDequeue(out _));

        var noSmtpResult = await evUnconfigured.AdminResendVerificationAsync(unverifiedUser.Id, "https://stars-two-chi.vercel.app/verify-email");
        Assert.False(noSmtpResult.IsSuccess);
        Assert.Contains("SMTP is not configured", noSmtpResult.Message, StringComparison.OrdinalIgnoreCase);
        Assert.False(queue.TryDequeue(out _));

        var configuredEmail = new Mock<IEmailService>();
        configuredEmail.SetupGet(e => e.IsConfigured).Returns(true);
        var evConfigured = new EmailVerificationService(
            db, configuredEmail.Object, auditMock.Object, NullLogger<EmailVerificationService>.Instance, queue);

        var okResult = await evConfigured.AdminResendVerificationAsync(unverifiedUser.Id, "https://stars-two-chi.vercel.app/verify-email", Guid.NewGuid());
        Assert.True(okResult.IsSuccess);
        Assert.True(queue.TryDequeue(out var queued));
        Assert.Equal(EmailJobKind.EmailVerification, queued!.Kind);
        Assert.Equal("unverified@example.com", queued.ToEmail);
    }
}
