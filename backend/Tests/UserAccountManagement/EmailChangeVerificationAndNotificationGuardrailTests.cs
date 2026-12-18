using System.Security.Claims;
using Backend.Controllers;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.AuthenticationAndCredentials;
using Backend.Modules.DmsIntegration;
using Backend.Modules.Email;
using Backend.Modules.FomsIntegration;
using Backend.Modules.Notifications;
using Backend.Modules.TaskManagement;
using Backend.Modules.UserAccountManagement;
using Backend.Modules.Utilities;
using Backend.Tests.AuthenticationAndCredentials;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using Task = System.Threading.Tasks.Task;
using TaskStatus = Backend.Models.Enums.TaskStatus;

namespace Backend.Tests.UserAccountManagement;

/// <summary>
/// Verify-before-switch email changes (OWASP ASVS V2.2, NIST SP 800-63B §6.1.2, CWE-620) and the verified-only
/// operational email guardrail (CWE-200 / CWE-359).
/// </summary>
public class EmailChangeVerificationAndNotificationGuardrailTests
{
    private const string OriginalHash = "original-password-hash";

    private readonly CapturingEmailQueue _queue = new();
    private readonly Mock<IEmailService> _email = new();
    private readonly Mock<IFomsIntegrationService> _foms = new();
    private readonly Mock<IAuditLogService> _audit = new();

    public EmailChangeVerificationAndNotificationGuardrailTests()
    {
        _foms.Setup(f => f.IsConfigured).Returns(true);
        _foms.Setup(f => f.ProvisionUserAsync(
                It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(),
                It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<decimal?>(), It.IsAny<DateTime?>(), It.IsAny<string?>()))
            .ReturnsAsync(ApiResponseDTO<bool>.Success(true));
    }

    private static AppDbContext NewDb(string? name = null) => new(new DbContextOptionsBuilder<AppDbContext>()
        .UseInMemoryDatabase(name ?? Guid.NewGuid().ToString())
        .Options);

    private static string UniqueEmail(string prefix) => $"{prefix}.{Guid.NewGuid():N}@test.com";

    private UserService CreateUserService(AppDbContext db) => new(
        db,
        _email.Object,
        Mock.Of<IEmailVerificationService>(),
        _audit.Object,
        Mock.Of<IDmsIntegrationService>(),
        _foms.Object,
        new ConfigurationBuilder().Build(),
        NullLogger<UserService>.Instance,
        emailBackgroundQueue: _queue);

    private EmailVerificationService CreateVerificationService(AppDbContext db) => new(
        db, _email.Object, _audit.Object, NullLogger<EmailVerificationService>.Instance, _queue, null, _foms.Object);

    private static async Task<User> SeedUserAsync(
        AppDbContext db, string? email = null, bool verified = true, UserRole role = UserRole.Encoder,
        bool deactivated = false, bool archived = false, string? pendingEmail = null)
    {
        var user = new User
        {
            EmployeeNumber = Guid.NewGuid().ToString("N")[..10],
            Email = email ?? UniqueEmail("user"),
            FirstName = "Ana",
            LastName = "Cruz",
            Role = role,
            PasswordHash = OriginalHash,
            IsEmailVerified = verified,
            EmailNotificationsEnabled = true, // operational email is opt-in
            IsPasswordChanged = true,
            IsActive = !deactivated,
            IsDeactivated = deactivated,
            IsArchived = archived,
            PendingEmail = pendingEmail,
            AllowedSystems = "STARS,FOMS"
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();
        return user;
    }

    private EmailQueueItem Single(EmailJobKind kind) => Assert.Single(_queue.Items, i => i.Kind == kind);

    private void VerifyFomsNeverGot(string email) => _foms.Verify(f => f.ProvisionUserAsync(
        It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), email, It.IsAny<string?>(),
        It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<decimal?>(), It.IsAny<DateTime?>(), It.IsAny<string?>()), Times.Never);

    private void VerifyFomsGot(string email) => _foms.Verify(f => f.ProvisionUserAsync(
        It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), email, It.IsAny<string?>(),
        It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<decimal?>(), It.IsAny<DateTime?>(), It.IsAny<string?>()), Times.Once);

    // ── EC-1 / EC-2: verified account keeps its email until the new one is proven ─────────────────────

    [Fact]
    public async Task VerifiedSelfServiceChange_KeepsEmail_SetsPending_QueuesLinkAndAlert_NoFomsSync()
    {
        using var db = NewDb();
        var user = await SeedUserAsync(db);
        var oldEmail = user.Email;
        var newEmail = UniqueEmail("new");

        var result = await CreateUserService(db).UpdateAsync(user.Id, new UpdateUserDTO { Email = newEmail }, user.Id, "https://stars.example");

        Assert.True(result.IsSuccess);
        var saved = await db.Users.AsNoTracking().SingleAsync(u => u.Id == user.Id);
        Assert.Equal(oldEmail, saved.Email);
        Assert.True(saved.IsEmailVerified); // not locked out of login or password reset
        Assert.Equal(newEmail, saved.PendingEmail);
        Assert.NotNull(saved.PendingEmailRequestedAt);
        Assert.NotNull(saved.EmailVerificationToken);
        Assert.InRange(saved.EmailVerificationTokenExpiry!.Value, DateTime.UtcNow.AddHours(23.9), DateTime.UtcNow.AddHours(24.1));

        var link = Single(EmailJobKind.EmailChangeVerification);
        Assert.Equal(newEmail, link.ToEmail);
        Assert.Equal("https://stars.example/verify-email", link.UrlOrEmployeeNumber);
        Assert.Equal(TokenHasher.HashToken(link.TokenOrPassword!), saved.EmailVerificationToken); // only the hash is stored

        var alert = Single(EmailJobKind.EmailChangeSecurityAlert);
        Assert.Equal(oldEmail, alert.ToEmail);
        Assert.Equal(newEmail, alert.PendingNewEmail);
        Assert.False(alert.Completed);
        Assert.StartsWith("You", alert.InitiatedBy);
        Assert.DoesNotContain(_queue.Items, i => i.Kind == EmailJobKind.EmailVerification);

        Assert.Equal(oldEmail, result.Data!.Email);
        Assert.Equal(newEmail, result.Data.PendingEmail);
        Assert.True(result.Data.IsEmailVerified);
        Assert.Contains(newEmail, result.Message);
        VerifyFomsNeverGot(newEmail);
    }

    [Fact]
    public async Task VerifiedManagerChange_HoldsPending_AlertNamesManager()
    {
        using var db = NewDb();
        var manager = await SeedUserAsync(db, role: UserRole.Manager);
        var employee = await SeedUserAsync(db);
        var newEmail = UniqueEmail("emp-new");

        var result = await CreateUserService(db).UpdateAsync(employee.Id, new UpdateUserDTO { Email = newEmail }, manager.Id);

        Assert.True(result.IsSuccess);
        var saved = await db.Users.AsNoTracking().SingleAsync(u => u.Id == employee.Id);
        Assert.Equal(employee.Email, saved.Email);
        Assert.Equal(newEmail, saved.PendingEmail);
        Assert.Contains("Manager", Single(EmailJobKind.EmailChangeSecurityAlert).InitiatedBy);
        VerifyFomsNeverGot(newEmail);
    }

    [Fact]
    public async Task ResubmittingCurrentOrPendingEmail_ChangesNothing()
    {
        using var db = NewDb();
        var pending = UniqueEmail("pending");
        var user = await SeedUserAsync(db, pendingEmail: pending);
        user.EmailVerificationToken = "existing-hash";
        await db.SaveChangesAsync();
        var service = CreateUserService(db);

        Assert.True((await service.UpdateAsync(user.Id, new UpdateUserDTO { Email = user.Email.ToUpperInvariant() }, user.Id)).IsSuccess);
        Assert.True((await service.UpdateAsync(user.Id, new UpdateUserDTO { Email = pending }, user.Id)).IsSuccess);

        var saved = await db.Users.AsNoTracking().SingleAsync(u => u.Id == user.Id);
        Assert.Equal(pending, saved.PendingEmail);
        Assert.Equal("existing-hash", saved.EmailVerificationToken);
        Assert.Empty(_queue.Items);
    }

    // ── EC-10: unverified account (onboarding typo) is corrected directly ─────────────────────────────

    [Fact]
    public async Task UnverifiedAccount_EmailCorrection_UpdatesEmailDirectly_AndSendsVerification()
    {
        using var db = NewDb();
        var manager = await SeedUserAsync(db, role: UserRole.Manager);
        var employee = await SeedUserAsync(db, email: UniqueEmail("typo"), verified: false);
        var corrected = UniqueEmail("fixed");

        var result = await CreateUserService(db).UpdateAsync(employee.Id, new UpdateUserDTO { Email = corrected }, manager.Id);

        Assert.True(result.IsSuccess);
        var saved = await db.Users.AsNoTracking().SingleAsync(u => u.Id == employee.Id);
        Assert.Equal(corrected, saved.Email);
        Assert.False(saved.IsEmailVerified);
        Assert.Null(saved.PendingEmail);
        Assert.Equal(corrected, Single(EmailJobKind.EmailVerification).ToEmail);
        Assert.DoesNotContain(_queue.Items, i => i.Kind is EmailJobKind.EmailChangeSecurityAlert or EmailJobKind.EmailChangeVerification);
    }

    // ── EC-8: uniqueness against Email and other users' PendingEmail ──────────────────────────────────

    [Fact]
    public async Task EmailChange_ToAnotherUsersEmail_IsRejected()
    {
        using var db = NewDb();
        var other = await SeedUserAsync(db);
        var user = await SeedUserAsync(db);

        var result = await CreateUserService(db).UpdateAsync(user.Id, new UpdateUserDTO { Email = other.Email.ToUpperInvariant() }, user.Id);

        Assert.False(result.IsSuccess);
        Assert.Equal("Email already exists", result.Message);
        Assert.Null((await db.Users.AsNoTracking().SingleAsync(u => u.Id == user.Id)).PendingEmail);
        Assert.Empty(_queue.Items);
    }

    [Fact]
    public async Task EmailChange_ToAnotherUsersPendingEmail_IsRejected()
    {
        using var db = NewDb();
        var squatted = UniqueEmail("squat");
        await SeedUserAsync(db, pendingEmail: squatted);
        var user = await SeedUserAsync(db);

        var result = await CreateUserService(db).UpdateAsync(user.Id, new UpdateUserDTO { Email = squatted }, user.Id);

        Assert.False(result.IsSuccess);
        Assert.Equal("Email already exists", result.Message);
        Assert.Empty(_queue.Items);
    }

    // ── EC-5 / EC-6 / EC-7: completion, replay and superseding ────────────────────────────────────────

    [Fact]
    public async Task VerifyEmailAsync_SwapsPendingIntoEmail_SyncsFoms_AlertsOldEmail_NoCredentials()
    {
        using var db = NewDb();
        var user = await SeedUserAsync(db);
        var oldEmail = user.Email;
        var newEmail = UniqueEmail("swap");
        await CreateUserService(db).UpdateAsync(user.Id, new UpdateUserDTO { Email = newEmail }, user.Id);
        var token = Single(EmailJobKind.EmailChangeVerification).TokenOrPassword!;
        _queue.Items.Clear();

        var result = await CreateVerificationService(db).VerifyEmailAsync(token);

        Assert.True(result.IsSuccess);
        Assert.Contains(newEmail, result.Message);
        var saved = await db.Users.AsNoTracking().SingleAsync(u => u.Id == user.Id);
        Assert.Equal(newEmail, saved.Email);
        Assert.True(saved.IsEmailVerified);
        Assert.Null(saved.PendingEmail);
        Assert.Null(saved.PendingEmailRequestedAt);
        Assert.Null(saved.EmailVerificationToken);
        Assert.Null(saved.EmailVerificationTokenExpiry);
        Assert.Equal(OriginalHash, saved.PasswordHash);
        Assert.Null(saved.TempPasswordExpiresAtUtc);
        Assert.DoesNotContain(_queue.Items, i => i.Kind == EmailJobKind.WelcomeCredentials);

        var alert = Single(EmailJobKind.EmailChangeSecurityAlert);
        Assert.Equal(oldEmail, alert.ToEmail);
        Assert.True(alert.Completed);
        VerifyFomsGot(newEmail);
    }

    [Fact]
    public async Task VerifyEmailAsync_ReplayedEmailChangeToken_FailsSecondTime()
    {
        var dbName = Guid.NewGuid().ToString();
        using var db = NewDb(dbName);
        var user = await SeedUserAsync(db);
        var newEmail = UniqueEmail("replay");
        await CreateUserService(db).UpdateAsync(user.Id, new UpdateUserDTO { Email = newEmail }, user.Id);
        var token = Single(EmailJobKind.EmailChangeVerification).TokenOrPassword!;

        using var db1 = NewDb(dbName);
        using var db2 = NewDb(dbName);
        await db2.Users.SingleAsync(u => u.Id == user.Id); // second request loaded the row before the first saved

        Assert.True((await CreateVerificationService(db1).VerifyEmailAsync(token)).IsSuccess);
        var second = await CreateVerificationService(db2).VerifyEmailAsync(token);

        Assert.False(second.IsSuccess);
        Assert.Equal(newEmail, (await NewDb(dbName).Users.SingleAsync(u => u.Id == user.Id)).Email);
        Assert.Single(_queue.Items, i => i.Kind == EmailJobKind.EmailChangeSecurityAlert && i.Completed);
    }

    [Fact]
    public async Task SecondEmailChange_SupersedesPending_AndInvalidatesFirstLink()
    {
        using var db = NewDb();
        var user = await SeedUserAsync(db);
        var service = CreateUserService(db);
        var first = UniqueEmail("first");
        var second = UniqueEmail("second");

        await service.UpdateAsync(user.Id, new UpdateUserDTO { Email = first }, user.Id);
        var firstToken = _queue.Items.Last(i => i.Kind == EmailJobKind.EmailChangeVerification).TokenOrPassword!;
        await service.UpdateAsync(user.Id, new UpdateUserDTO { Email = second }, user.Id);
        var secondToken = _queue.Items.Last(i => i.Kind == EmailJobKind.EmailChangeVerification).TokenOrPassword!;

        var verifier = CreateVerificationService(db);
        Assert.False((await verifier.VerifyEmailAsync(firstToken)).IsSuccess);
        Assert.True((await verifier.VerifyEmailAsync(secondToken)).IsSuccess);
        Assert.Equal(second, (await db.Users.AsNoTracking().SingleAsync(u => u.Id == user.Id)).Email);
    }

    [Fact]
    public async Task VerifyEmailAsync_WhenPendingAddressWasClaimedMeanwhile_KeepsOldEmail()
    {
        using var db = NewDb();
        var user = await SeedUserAsync(db);
        var oldEmail = user.Email;
        var newEmail = UniqueEmail("claimed");
        await CreateUserService(db).UpdateAsync(user.Id, new UpdateUserDTO { Email = newEmail }, user.Id);
        var token = Single(EmailJobKind.EmailChangeVerification).TokenOrPassword!;
        await SeedUserAsync(db, email: newEmail); // e.g. registered directly before the link was clicked

        var result = await CreateVerificationService(db).VerifyEmailAsync(token);

        Assert.False(result.IsSuccess);
        var saved = await db.Users.AsNoTracking().SingleAsync(u => u.Id == user.Id);
        Assert.Equal(oldEmail, saved.Email);
        Assert.True(saved.IsEmailVerified);
        Assert.Null(saved.PendingEmail);
        Assert.Null(saved.EmailVerificationToken);
    }

    [Fact]
    public async Task VerifyEmailAsync_OnboardingFlow_StillIssuesCredentials()
    {
        using var db = NewDb();
        var user = await SeedUserAsync(db, verified: false);
        user.IsPasswordChanged = false;
        user.EmailVerificationToken = TokenHasher.HashToken("onboarding-token");
        user.EmailVerificationTokenExpiry = DateTime.UtcNow.AddHours(1);
        await db.SaveChangesAsync();

        var result = await CreateVerificationService(db).VerifyEmailAsync("onboarding-token");

        Assert.True(result.IsSuccess);
        Assert.Equal(user.Email, Single(EmailJobKind.WelcomeCredentials).ToEmail);
    }

    // ── EC-9: cancel ─────────────────────────────────────────────────────────────────────────────────

    [Fact]
    public async Task CancelPendingEmail_ByOwner_ClearsStateAndKillsLink()
    {
        using var db = NewDb();
        var user = await SeedUserAsync(db);
        var service = CreateUserService(db);
        await service.UpdateAsync(user.Id, new UpdateUserDTO { Email = UniqueEmail("cancel") }, user.Id);
        var token = Single(EmailJobKind.EmailChangeVerification).TokenOrPassword!;

        var result = await service.CancelPendingEmailAsync(user.Id, user.Id);

        Assert.True(result.IsSuccess);
        var saved = await db.Users.AsNoTracking().SingleAsync(u => u.Id == user.Id);
        Assert.Null(saved.PendingEmail);
        Assert.Null(saved.PendingEmailRequestedAt);
        Assert.Null(saved.EmailVerificationToken);
        Assert.Null(saved.EmailVerificationTokenExpiry);
        Assert.Equal(user.Email, saved.Email);
        Assert.False((await CreateVerificationService(db).VerifyEmailAsync(token)).IsSuccess);
    }

    [Fact]
    public async Task CancelPendingEmail_ByManager_Succeeds_AndWithoutPending_Fails()
    {
        using var db = NewDb();
        var manager = await SeedUserAsync(db, role: UserRole.Manager);
        var user = await SeedUserAsync(db, pendingEmail: UniqueEmail("p"));
        var service = CreateUserService(db);

        Assert.True((await service.CancelPendingEmailAsync(user.Id, manager.Id)).IsSuccess);
        var again = await service.CancelPendingEmailAsync(user.Id, manager.Id);
        Assert.False(again.IsSuccess);
        Assert.Contains("no pending email change", again.Message);
    }

    [Fact]
    public async Task CancelPendingEmail_ByThirdParty_Returns403_AndKeepsPending()
    {
        using var db = NewDb();
        var pending = UniqueEmail("keep");
        var user = await SeedUserAsync(db, pendingEmail: pending);
        var stranger = await SeedUserAsync(db);
        var controller = new UserController(CreateUserService(db), Mock.Of<IAuthService>())
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity(
                        new[] { new Claim(ClaimTypes.NameIdentifier, stranger.Id.ToString()) }, "test"))
                }
            }
        };

        var response = await controller.CancelPendingEmail(user.Id);

        Assert.Equal(403, Assert.IsType<ObjectResult>(response).StatusCode);
        Assert.Equal(pending, (await db.Users.AsNoTracking().SingleAsync(u => u.Id == user.Id)).PendingEmail);
    }

    // ── Resend and status ────────────────────────────────────────────────────────────────────────────

    [Fact]
    public async Task AdminResend_WithPendingChange_SendsEmailChangeLinkToPendingAddress()
    {
        using var db = NewDb();
        var pending = UniqueEmail("resend");
        var user = await SeedUserAsync(db, pendingEmail: pending);
        _email.Setup(e => e.IsConfigured).Returns(true);

        var result = await CreateVerificationService(db).AdminResendVerificationAsync(user.Id, "https://stars.example/verify-email", Guid.NewGuid());

        Assert.True(result.IsSuccess);
        Assert.Contains(pending, result.Message);
        var link = Single(EmailJobKind.EmailChangeVerification);
        Assert.Equal(pending, link.ToEmail);
        Assert.Equal(TokenHasher.HashToken(link.TokenOrPassword!),
            (await db.Users.AsNoTracking().SingleAsync(u => u.Id == user.Id)).EmailVerificationToken);
    }

    [Fact]
    public async Task AdminResend_VerifiedWithoutPending_StillRefused()
    {
        using var db = NewDb();
        var user = await SeedUserAsync(db);

        var result = await CreateVerificationService(db).AdminResendVerificationAsync(user.Id, "https://x/verify-email");

        Assert.False(result.IsSuccess);
        Assert.Empty(_queue.Items);
    }

    [Fact]
    public async Task PublicResend_WithPendingChange_TargetsPendingAddress_WithGenericMessage()
    {
        using var db = NewDb();
        var pending = UniqueEmail("public");
        var user = await SeedUserAsync(db, pendingEmail: pending);

        var result = await CreateVerificationService(db).ResendVerificationAsync(user.Id, null, "https://x/verify-email");

        Assert.True(result.IsSuccess);
        Assert.StartsWith("If an account matches", result.Message);
        Assert.Equal(pending, Single(EmailJobKind.EmailChangeVerification).ToEmail);
        Assert.Equal(user.Email, (await db.Users.AsNoTracking().SingleAsync(u => u.Id == user.Id)).Email);
    }

    [Fact]
    public async Task VerificationStatus_ReportsPendingEmailChange()
    {
        using var db = NewDb();
        var pending = UniqueEmail("status");
        var user = await SeedUserAsync(db, pendingEmail: pending);

        var status = (await CreateVerificationService(db).GetVerificationStatusAsync(user.Id)).Data!;

        Assert.Equal("Pending Email Change", status.Status);
        Assert.Equal(pending, status.PendingEmail);
        Assert.True(status.IsEmailVerified);
    }

    // ── EC-3 / EC-4: operational email only to verified, active addresses ─────────────────────────────

    private NotificationService CreateNotificationService(AppDbContext db) =>
        new(db, _email.Object, _audit.Object, NullLogger<NotificationService>.Instance, _queue);

    [Theory]
    [InlineData(false, false, false)]
    [InlineData(true, true, false)]
    [InlineData(true, false, true)]
    public async Task SendNotificationAsync_SkipsEmailForUnverifiedDeactivatedOrArchived_ButKeepsInApp(
        bool verified, bool deactivated, bool archived)
    {
        using var db = NewDb();
        var user = await SeedUserAsync(db, verified: verified, deactivated: deactivated, archived: archived);

        await CreateNotificationService(db).SendNotificationAsync(user.Id, NotificationType.TaskAssigned, "Assigned", "New task");

        Assert.Equal(1, await db.Notifications.CountAsync(n => n.RecipientId == user.Id));
        Assert.Empty(_queue.Items);
    }

    [Fact]
    public async Task SendNotificationAsync_WhilePending_EmailsOnlyTheVerifiedAddress()
    {
        using var db = NewDb();
        var pending = UniqueEmail("pending");
        var user = await SeedUserAsync(db, pendingEmail: pending);

        await CreateNotificationService(db).SendNotificationAsync(user.Id, NotificationType.TaskAssigned, "Assigned", "New task");

        Assert.Equal(user.Email, Assert.Single(_queue.Items).ToEmail);
    }

    [Fact]
    public async Task SendBulkNotificationAsync_EmailsOnlyVerifiedActiveRecipients_InAppForAll()
    {
        using var db = NewDb();
        var verified = await SeedUserAsync(db);
        var pendingUser = await SeedUserAsync(db, pendingEmail: UniqueEmail("pending"));
        var unverified = await SeedUserAsync(db, verified: false);
        var deactivated = await SeedUserAsync(db, deactivated: true);
        var archived = await SeedUserAsync(db, archived: true);
        var ids = new List<Guid> { verified.Id, pendingUser.Id, unverified.Id, deactivated.Id, archived.Id };

        await CreateNotificationService(db).SendBulkNotificationAsync(ids, NotificationType.Announcement, "Notice", "Hello");

        Assert.Equal(5, await db.Notifications.CountAsync());
        Assert.Equal(
            new[] { verified.Email, pendingUser.Email }.OrderBy(e => e),
            _queue.Items.Select(i => i.ToEmail).OrderBy(e => e));
    }

    [Fact]
    public async Task OverdueCheck_EscalatesOnlyToVerifiedActiveAddresses_NeverPending()
    {
        var dbName = Guid.NewGuid().ToString();
        using var db = NewDb(dbName);
        var pendingAddress = UniqueEmail("pending");
        var creator = await SeedUserAsync(db, role: UserRole.Coordinator);
        var pendingUser = await SeedUserAsync(db, pendingEmail: pendingAddress);
        var unverified = await SeedUserAsync(db, verified: false);
        var deactivated = await SeedUserAsync(db, deactivated: true);
        var archived = await SeedUserAsync(db, archived: true);
        var task = new Backend.Models.Task
        {
            Title = "Late delivery",
            Description = "Overdue",
            Deadline = DateTime.UtcNow.AddDays(-1),
            Status = TaskStatus.InProgress,
            CreatedById = creator.Id
        };
        foreach (var assignee in new[] { pendingUser, unverified, deactivated, archived })
            task.Assignments.Add(new TaskAssignment { TaskId = task.Id, AssignedUserId = assignee.Id });
        db.Tasks.Add(task);
        await db.SaveChangesAsync();

        var services = new ServiceCollection();
        services.AddDbContext<AppDbContext>(o => o.UseInMemoryDatabase(dbName));
        services.AddSingleton(_email.Object);
        services.AddSingleton(_audit.Object);
        services.AddScoped<INotificationService>(sp => new NotificationService(
            sp.GetRequiredService<AppDbContext>(), _email.Object, _audit.Object, NullLogger<NotificationService>.Instance, _queue));
        using var provider = services.BuildServiceProvider();

        await new OverdueCheckService(provider, NullLogger<OverdueCheckService>.Instance).CheckOverdueTasksAsync(CancellationToken.None);

        var escalated = _email.Invocations
            .Where(i => i.Method.Name == nameof(IEmailService.SendOverdueEscalationEmailAsync))
            .Select(i => (string)i.Arguments[0])
            .OrderBy(e => e)
            .ToList();
        Assert.Equal(new[] { creator.Email, pendingUser.Email }.OrderBy(e => e), escalated);
        Assert.DoesNotContain(pendingAddress, escalated);
        Assert.Equal(5, await NewDb(dbName).Notifications.CountAsync()); // in-app reaches every recipient
    }

    // ── Templates, queue hygiene and startup DDL ─────────────────────────────────────────────────────

    [Fact]
    public void EmailChangeQueueItems_NeverPrintTheToken()
    {
        var item = EmailQueueItem.CreateEmailChangeVerification("a@test.com", "Ana", "secret-token-value", "https://x/verify-email");

        Assert.DoesNotContain("secret-token-value", item.ToString());
        Assert.Equal(EmailService.EmailChangeVerificationSubject, item.Title);
    }

    [Fact]
    public void EmailChangeTemplates_HtmlEncodeUserInput()
    {
        var service = new EmailService(
            Microsoft.Extensions.Options.Options.Create(new SmtpSettings()),
            NullLogger<EmailService>.Instance,
            new ConfigurationBuilder().Build());

        var (_, linkBody) = service.BuildEmailChangeVerificationEmail("<b>Ana</b>", "tok", "https://x/verify-email");
        var (subject, alertBody) = service.BuildEmailChangeSecurityAlertEmail("Ana", "<script>x</script>@test.com", "You", false, DateTime.UtcNow);

        Assert.Contains("&lt;b&gt;Ana&lt;/b&gt;", linkBody);
        Assert.Contains("Verify Email Change", linkBody);
        Assert.DoesNotContain("<script>", alertBody);
        Assert.Equal(EmailService.EmailChangeRequestedAlertSubject, subject);
    }

    [Fact]
    public void StartupDdl_AddsPendingEmailColumnsAndPartialIndex()
    {
        Assert.Contains(@"ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""PendingEmail"" character varying(100) NULL;", DatabaseStartupDdl.StartupDdlSql);
        Assert.Contains(@"ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""PendingEmailRequestedAt"" timestamp with time zone NULL;", DatabaseStartupDdl.StartupDdlSql);
        Assert.Contains(@"CREATE INDEX IF NOT EXISTS ""IX_Users_PendingEmail"" ON ""Users"" (LOWER(""PendingEmail"")) WHERE ""PendingEmail"" IS NOT NULL;", DatabaseStartupDdl.StartupDdlSql);
    }
}
