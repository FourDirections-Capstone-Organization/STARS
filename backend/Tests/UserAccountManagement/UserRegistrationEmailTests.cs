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
using Backend.Modules.Utilities;
using Microsoft.AspNetCore.Identity;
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

    private static EmailVerificationService CreateVerificationService(
        AppDbContext db,
        IEmailBackgroundQueue? queue,
        IEmailService? emailService = null,
        IDmsIntegrationService? dms = null,
        IFomsIntegrationService? foms = null)
    {
        if (emailService is null)
        {
            var emailMock = new Mock<IEmailService>();
            emailMock.SetupGet(e => e.IsConfigured).Returns(true);
            emailService = emailMock.Object;
        }

        return new EmailVerificationService(
            db,
            emailService,
            new Mock<IAuditLogService>().Object,
            NullLogger<EmailVerificationService>.Instance,
            queue,
            dms,
            foms);
    }

    private static List<EmailQueueItem> Drain(EmailBackgroundQueue queue)
    {
        var items = new List<EmailQueueItem>();
        while (queue.TryDequeue(out var item) && item is not null)
            items.Add(item);
        return items;
    }

    private static User CreatePendingUser(string employeeNumber, string email, string? allowedSystems = "STARS")
    {
        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = employeeNumber,
            Email = email,
            FirstName = "Pending",
            LastName = "Employee",
            Role = UserRole.Coordinator,
            AllowedSystems = allowedSystems ?? "STARS",
            IsActive = false,
            IsEmailVerified = false,
            IsPasswordChanged = false,
            EmailVerificationTokenExpiry = DateTime.UtcNow.AddHours(24)
        };
        user.PasswordHash = new PasswordHasher<User>().HashPassword(user, "Bootstrap#Pass2345");
        return user;
    }

    [Fact]
    public async System.Threading.Tasks.Task RegisterAsync_EnqueuesOnlyVerificationEmail_WithNoCredentials()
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
        Assert.False(user.IsActive);
        Assert.False(user.IsEmailVerified);
        Assert.False(user.IsPasswordChanged);
        Assert.False(string.IsNullOrWhiteSpace(user.PasswordHash));
        // No temporary password is live until the employee verifies their mailbox
        Assert.Null(user.TempPasswordExpiresAtUtc);

        // EC-01: exactly one email, the verification link, and no WelcomeCredentials email
        var items = Drain(queue);
        var only = Assert.Single(items);
        Assert.Equal(EmailJobKind.EmailVerification, only.Kind);
        Assert.Equal("https://custom-frontend.example.com/verify-email", only.UrlOrEmployeeNumber);
        Assert.DoesNotContain(items, i => i.Kind == EmailJobKind.WelcomeCredentials);
    }

    [Fact]
    public async System.Threading.Tasks.Task RegisterThenVerify_IssuesFreshTemporaryPasswordOnce_AndReplayFails()
    {
        using var db = CreateInMemoryDb();
        var (service, queue, _) = CreateService(db, smtpConfigured: true);

        var register = await service.RegisterAsync(new RegisterUserDTO
        {
            EmployeeNumber = "EMP-9101",
            Email = "staged@example.com",
            FirstName = "Stage",
            LastName = "Two",
            Role = UserRole.Coordinator
        });
        Assert.True(register.IsSuccess);

        var verificationEmail = Assert.Single(Drain(queue));
        var rawToken = verificationEmail.TokenOrPassword!;
        var bootstrapHash = (await db.Users.SingleAsync(u => u.EmployeeNumber == "EMP-9101")).PasswordHash;

        var evService = CreateVerificationService(db, queue);
        var before = DateTime.UtcNow;
        var verify = await evService.VerifyEmailAsync(rawToken);

        // EC-02: account activated, fresh password with a 24h expiry, one credentials email
        Assert.True(verify.IsSuccess);
        Assert.Contains("login credentials have been sent", verify.Message);

        var user = await db.Users.SingleAsync(u => u.EmployeeNumber == "EMP-9101");
        Assert.True(user.IsEmailVerified);
        Assert.True(user.IsActive);
        Assert.False(user.IsPasswordChanged);
        Assert.Null(user.EmailVerificationToken);
        Assert.Null(user.EmailVerificationTokenExpiry);
        Assert.NotEqual(bootstrapHash, user.PasswordHash);
        Assert.NotNull(user.TempPasswordExpiresAtUtc);
        Assert.InRange(user.TempPasswordExpiresAtUtc!.Value, before.AddHours(24).AddSeconds(-5), DateTime.UtcNow.AddHours(24).AddSeconds(5));

        var welcome = Assert.Single(Drain(queue));
        Assert.Equal(EmailJobKind.WelcomeCredentials, welcome.Kind);
        Assert.Equal("staged@example.com", welcome.ToEmail);
        Assert.Equal("EMP-9101", welcome.UrlOrEmployeeNumber);
        var tempPassword = welcome.TokenOrPassword!;
        Assert.Equal(16, tempPassword.Length);
        Assert.True(PasswordValidator.Validate(tempPassword).IsValid);
        Assert.NotEqual(PasswordVerificationResult.Failed,
            new PasswordHasher<User>().VerifyHashedPassword(user, user.PasswordHash, tempPassword));

        // EC-10: the queued item never prints the temporary password or the token
        Assert.DoesNotContain(tempPassword, welcome.ToString());
        Assert.DoesNotContain(rawToken, verificationEmail.ToString());

        // EC-03: the link is single use; a replay fails and never issues duplicate credentials
        var hashAfterFirstVerify = user.PasswordHash;
        var replay = await evService.VerifyEmailAsync(rawToken);
        Assert.False(replay.IsSuccess);
        Assert.Empty(Drain(queue));
        Assert.Equal(hashAfterFirstVerify, (await db.Users.SingleAsync(u => u.EmployeeNumber == "EMP-9101")).PasswordHash);
    }

    [Fact]
    public async System.Threading.Tasks.Task VerifyEmailAsync_ForOnboardedUser_DoesNotResetPasswordOrSendCredentials()
    {
        using var db = CreateInMemoryDb();
        var queue = new EmailBackgroundQueue();
        var user = CreatePendingUser("EMP-9102", "changed@example.com");
        user.IsPasswordChanged = true; // already onboarded, re-verifying a changed email address
        const string rawToken = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
        user.EmailVerificationToken = TokenHasher.HashToken(rawToken);
        db.Users.Add(user);
        await db.SaveChangesAsync();
        var originalHash = user.PasswordHash;

        var dmsMock = new Mock<IDmsIntegrationService>();
        var fomsMock = new Mock<IFomsIntegrationService>();
        var result = await CreateVerificationService(db, queue, dms: dmsMock.Object, foms: fomsMock.Object).VerifyEmailAsync(rawToken);

        // EC-04
        Assert.True(result.IsSuccess);
        Assert.Equal("Account verified successfully. You may now log in.", result.Message);
        var updated = await db.Users.SingleAsync(u => u.Id == user.Id);
        Assert.True(updated.IsEmailVerified);
        Assert.True(updated.IsPasswordChanged);
        Assert.Equal(originalHash, updated.PasswordHash);
        Assert.Null(updated.TempPasswordExpiresAtUtc);
        Assert.Empty(Drain(queue));
        dmsMock.VerifyNoOtherCalls();
        fomsMock.VerifyNoOtherCalls();
    }

    [Fact]
    public async System.Threading.Tasks.Task VerifyEmailAsync_SyncsIssuedPasswordToAssignedCompanionSystems()
    {
        using var db = CreateInMemoryDb();
        var queue = new EmailBackgroundQueue();
        var user = CreatePendingUser("EMP-9103", "multi@example.com", "STARS,DMS,FOMS");
        user.DmsRole = "Dispatcher";
        const string rawToken = "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0";
        user.EmailVerificationToken = TokenHasher.HashToken(rawToken);
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var dmsMock = new Mock<IDmsIntegrationService>();
        dmsMock.SetupGet(d => d.IsConfigured).Returns(true);
        dmsMock.Setup(d => d.ProvisionEmployeeAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(),
                It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<List<string>?>(), It.IsAny<string?>()))
            .ReturnsAsync(ApiResponseDTO<bool>.Success(true));
        var fomsMock = new Mock<IFomsIntegrationService>();
        fomsMock.SetupGet(f => f.IsConfigured).Returns(true);
        fomsMock.Setup(f => f.SyncPasswordAsync(It.IsAny<string>(), It.IsAny<string>()))
            .ReturnsAsync(ApiResponseDTO<bool>.Success(true));

        var result = await CreateVerificationService(db, queue, dms: dmsMock.Object, foms: fomsMock.Object).VerifyEmailAsync(rawToken);

        Assert.True(result.IsSuccess);
        var emailed = Assert.Single(Drain(queue)).TokenOrPassword!;
        fomsMock.Verify(f => f.SyncPasswordAsync("EMP-9103", emailed), Times.Once);
        dmsMock.Verify(d => d.ProvisionEmployeeAsync("EMP-9103", It.IsAny<string>(), "Dispatcher",
            It.IsAny<string?>(), emailed, It.IsAny<List<string>?>(), It.IsAny<string?>()), Times.Once);
    }

    [Fact]
    public async System.Threading.Tasks.Task VerifyEmailAsync_CompanionSyncTimeout_IsBoundedAndNonFatal()
    {
        using var db = CreateInMemoryDb();
        var queue = new EmailBackgroundQueue();
        var user = CreatePendingUser("EMP-9104", "slowfoms@example.com", "STARS,FOMS");
        const string rawToken = "ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100";
        user.EmailVerificationToken = TokenHasher.HashToken(rawToken);
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var fomsMock = new Mock<IFomsIntegrationService>();
        fomsMock.SetupGet(f => f.IsConfigured).Returns(true);
        fomsMock.Setup(f => f.SyncPasswordAsync(It.IsAny<string>(), It.IsAny<string>()))
            .Returns(async () =>
            {
                await System.Threading.Tasks.Task.Delay(TimeSpan.FromSeconds(30));
                return ApiResponseDTO<bool>.Success(true);
            });

        var stopwatch = System.Diagnostics.Stopwatch.StartNew();
        var result = await CreateVerificationService(db, queue, foms: fomsMock.Object).VerifyEmailAsync(rawToken);
        stopwatch.Stop();

        Assert.True(result.IsSuccess);
        Assert.True(stopwatch.Elapsed < TimeSpan.FromSeconds(10), $"Verification waited {stopwatch.Elapsed.TotalSeconds:F1}s on FOMS");
        Assert.Equal(EmailJobKind.WelcomeCredentials, Assert.Single(Drain(queue)).Kind);
    }

    [Fact]
    public async System.Threading.Tasks.Task VerifyEmailAsync_WithoutQueue_FallsBackToDirectWelcomeEmail()
    {
        using var db = CreateInMemoryDb();
        var user = CreatePendingUser("EMP-9105", "direct@example.com");
        const string rawToken = "1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef";
        user.EmailVerificationToken = TokenHasher.HashToken(rawToken);
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var emailMock = new Mock<IEmailService>();
        emailMock.SetupGet(e => e.IsConfigured).Returns(true);

        var result = await CreateVerificationService(db, queue: null, emailService: emailMock.Object).VerifyEmailAsync(rawToken);

        Assert.True(result.IsSuccess);
        emailMock.Verify(e => e.SendWelcomeEmailAsync("direct@example.com", It.IsAny<string>(), "EMP-9105",
            It.Is<string>(p => p.Length == 16)), Times.Once);
    }

    [Fact]
    public async System.Threading.Tasks.Task EmailVerificationToken_IsAConcurrencyToken_SoOnlyOneRedemptionCanSave()
    {
        var dbName = $"stars_reg_email_race_{Guid.NewGuid()}";
        var options = new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase(dbName).Options;
        var user = CreatePendingUser("EMP-9106", "race@example.com");
        user.EmailVerificationToken = TokenHasher.HashToken("race-token");

        using (var seed = new AppDbContext(options))
        {
            seed.Users.Add(user);
            await seed.SaveChangesAsync();
        }

        using var first = new AppDbContext(options);
        using var second = new AppDbContext(options);
        var firstCopy = await first.Users.SingleAsync(u => u.Id == user.Id);
        var secondCopy = await second.Users.SingleAsync(u => u.Id == user.Id);

        firstCopy.EmailVerificationToken = null;
        firstCopy.IsEmailVerified = true;
        await first.SaveChangesAsync();

        secondCopy.EmailVerificationToken = null;
        secondCopy.IsEmailVerified = true;
        await Assert.ThrowsAsync<DbUpdateConcurrencyException>(() => second.SaveChangesAsync());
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
        Assert.Contains("SMTP is not configured; verification email was not delivered.", result.Message);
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
            IsEmailVerified = true,
            IsActive = true,
            IsDeactivated = false
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var before = DateTime.UtcNow;
        var result = await service.ResendLoginCredentialsAsync(user.Id, Guid.NewGuid());
        Assert.True(result.IsSuccess);

        var updated = await db.Users.FindAsync(user.Id);
        Assert.NotNull(updated);
        Assert.NotEqual("old-hash", updated!.PasswordHash);
        Assert.False(updated.IsPasswordChanged);
        Assert.Null(updated.RefreshToken);
        Assert.Null(updated.RefreshTokenExpiry);
        // EC-09: a fresh temporary password valid for 24 hours
        Assert.NotNull(updated.TempPasswordExpiresAtUtc);
        Assert.InRange(updated.TempPasswordExpiresAtUtc!.Value, before.AddHours(24).AddSeconds(-5), DateTime.UtcNow.AddHours(24).AddSeconds(5));

        Assert.True(queue.TryDequeue(out var queued));
        Assert.Equal(EmailJobKind.WelcomeCredentials, queued!.Kind);
        Assert.Equal("EMP-9004", queued.UrlOrEmployeeNumber);
        Assert.True(PasswordValidator.Validate(queued.TokenOrPassword!).IsValid);
        Assert.NotEqual(PasswordVerificationResult.Failed,
            new PasswordHasher<User>().VerifyHashedPassword(updated, updated.PasswordHash, queued.TokenOrPassword!));

        var cooldownResult = await service.ResendLoginCredentialsAsync(user.Id, Guid.NewGuid());
        Assert.False(cooldownResult.IsSuccess);
        Assert.Contains("wait", cooldownResult.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async System.Threading.Tasks.Task ResendLoginCredentialsAsync_RejectsUnverifiedAccount_WithoutTouchingCredentials()
    {
        using var db = CreateInMemoryDb();
        var (service, queue, _) = CreateService(db, smtpConfigured: true);

        var user = CreatePendingUser("EMP-9007", "pending-creds@example.com");
        db.Users.Add(user);
        await db.SaveChangesAsync();
        var originalHash = user.PasswordHash;

        var result = await service.ResendLoginCredentialsAsync(user.Id, Guid.NewGuid());

        // EC-09: verify-first cannot be bypassed through the Manager resend action
        Assert.False(result.IsSuccess);
        Assert.Contains("unverified account", result.Message);
        Assert.Contains("sent automatically once verified", result.Message);
        var unchanged = await db.Users.FindAsync(user.Id);
        Assert.Equal(originalHash, unchanged!.PasswordHash);
        Assert.Null(unchanged.TempPasswordExpiresAtUtc);
        Assert.Empty(Drain(queue));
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
