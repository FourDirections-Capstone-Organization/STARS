using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Reflection;
using Task = System.Threading.Tasks.Task;
using Backend.Controllers;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.AuthenticationAndCredentials;
using Backend.Modules.AuthenticationAndCredentials.Jwt;
using Backend.Modules.DmsIntegration;
using Backend.Modules.Email;
using Backend.Modules.FomsIntegration;
using Backend.Modules.RoleBasedAccessControl;
using Backend.Modules.TaskManagement;
using Backend.Modules.UserAccountManagement;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;
using Xunit;

namespace Backend.Tests.UserAccountManagement;

public class AccountDeactivationArchiveTests
{
    private static (
        AppDbContext db,
        UserService userService,
        AuthService authService,
        MemorySessionStateCache sessionCache,
        Mock<IDmsIntegrationService> mockDms,
        Mock<IFomsIntegrationService> mockFoms) CreateTestContext()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .Options;

        var db = new AppDbContext(options);
        var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var sessionCache = new MemorySessionStateCache(memoryCache);

        var mockEmail = new Mock<IEmailService>();
        var mockEmailVerification = new Mock<IEmailVerificationService>();
        var mockAuditLog = new Mock<IAuditLogService>();
        var mockDms = new Mock<IDmsIntegrationService>();
        var mockFoms = new Mock<IFomsIntegrationService>();
        var config = new ConfigurationBuilder().Build();

        mockDms.Setup(d => d.IsConfigured).Returns(true);
        mockFoms.Setup(f => f.IsConfigured).Returns(true);

        mockDms.Setup(d => d.ProvisionEmployeeAsync(
            It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<List<string>>(), It.IsAny<string>()))
            .ReturnsAsync(ApiResponseDTO<bool>.Success(true));

        mockFoms.Setup(f => f.ProvisionUserAsync(
            It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<decimal?>(), It.IsAny<DateTime?>(), It.IsAny<string>()))
            .ReturnsAsync(ApiResponseDTO<bool>.Success(true));

        var userService = new UserService(
            db,
            mockEmail.Object,
            mockEmailVerification.Object,
            mockAuditLog.Object,
            mockDms.Object,
            mockFoms.Object,
            config,
            NullLogger<UserService>.Instance,
            sessionStateCache: sessionCache);

        var jwtOptions = Options.Create(new JwtSettings
        {
            SecretKey = "SuperSecretKeyForTestingPurposes12345!",
            Issuer = "STARS",
            Audience = "STARS",
            ExpirationInMinutes = 60,
            RefreshTokenExpirationInDays = 7
        });

        var authService = new AuthService(
            db,
            jwtOptions,
            mockEmail.Object,
            mockAuditLog.Object,
            NullLogger<AuthService>.Instance,
            sessionStateCache: sessionCache);

        return (db, userService, authService, sessionCache, mockDms, mockFoms);
    }

    private static User CreateTestUser(
        string employeeNumber = "EMP-1001",
        string email = "employee@speedex.com",
        bool isActive = true,
        bool isDeactivated = false,
        bool isArchived = false,
        string password = "Password123!")
    {
        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = employeeNumber,
            Email = email,
            Username = employeeNumber.ToLowerInvariant(),
            FirstName = "Test",
            LastName = "User",
            Role = UserRole.Encoder,
            AllowedSystems = "STARS",
            IsActive = isActive,
            IsDeactivated = isDeactivated,
            IsArchived = isArchived,
            ArchivedAt = isArchived ? DateTime.UtcNow : null,
            IsEmailVerified = true,
            IsPasswordChanged = true,
            HasAcceptedTerms = true
        };
        user.PasswordHash = new PasswordHasher<User>().HashPassword(user, password);
        return user;
    }

    [Fact]
    public async Task QaDefectRepro_DeactivatedUserRemainsDeactivatedAcrossQueriesAndCanBeReactivated()
    {
        var (db, userService, authService, sessionCache, _, _) = CreateTestContext();
        var managerId = Guid.NewGuid();
        var user = CreateTestUser(employeeNumber: "EMP-QA-01", email: "qa.user@speedex.com");
        db.Users.Add(user);
        await db.SaveChangesAsync();

        // Seed session cache to verify invalidation on deactivate and activate
        sessionCache.Set(user.Id, new SessionCacheEntry(true, false, Guid.NewGuid(), DateTime.UtcNow));

        // 1. Manager deactivates employee
        var deactivateResult = await userService.DeactivateAsync(user.Id, managerId);
        Assert.True(deactivateResult.IsSuccess);
        Assert.Null(sessionCache.Get(user.Id));

        // 2. Deactivated employee attempts to log in -> blocked
        var failedLogin = await authService.LoginAsync(new LoginDTO
        {
            Identifier = user.Email,
            Password = "Password123!"
        });
        Assert.False(failedLogin.IsSuccess);

        // 3. Manager logs back in and fetches directory / detail / employee-number
        var allResult = await userService.GetAllAsync(pageNumber: 1, pageSize: 50);
        Assert.True(allResult.IsSuccess);
        var fromList = Assert.Single(allResult.Data!.Items, u => u.Id == user.Id);
        Assert.Equal("Deactivated", fromList.AccountStatus);
        Assert.True(fromList.IsDeactivated);
        Assert.False(fromList.IsArchived);

        var byIdResult = await userService.GetByIdAsync(user.Id);
        Assert.True(byIdResult.IsSuccess);
        Assert.Equal("Deactivated", byIdResult.Data!.AccountStatus);
        Assert.True(byIdResult.Data.IsDeactivated);
        Assert.False(byIdResult.Data.IsArchived);

        var byEmpNumResult = await userService.GetByEmployeeNumberAsync(user.EmployeeNumber);
        Assert.True(byEmpNumResult.IsSuccess);
        Assert.Equal("Deactivated", byEmpNumResult.Data!.AccountStatus);
        Assert.True(byEmpNumResult.Data.IsDeactivated);
        Assert.False(byEmpNumResult.Data.IsArchived);

        // 4. Manager reactivates employee
        sessionCache.Set(user.Id, new SessionCacheEntry(false, true, null, null));
        var activateResult = await userService.ActivateAsync(user.Id, managerId);
        Assert.True(activateResult.IsSuccess);
        Assert.Null(sessionCache.Get(user.Id));

        // 5. Reactivated employee logs in successfully
        var successLogin = await authService.LoginAsync(new LoginDTO
        {
            Identifier = user.Email,
            Password = "Password123!"
        });
        Assert.True(successLogin.IsSuccess);
        Assert.NotNull(successLogin.Data?.AccessToken);
    }

    [Fact]
    public async Task ArchiveAsync_SetsReadOnlyTerminalState_RevokesTokens_AndBlocksMutationsAndLogin()
    {
        var (db, userService, authService, sessionCache, _, _) = CreateTestContext();
        var managerId = Guid.NewGuid();
        var user = CreateTestUser(employeeNumber: "EMP-ARC-01", email: "archive.user@speedex.com");
        var sessionId = Guid.NewGuid();
        user.RefreshToken = "refresh-token-123";
        user.RefreshTokenExpiry = DateTime.UtcNow.AddDays(7);
        user.ActiveSessionId = sessionId;
        user.LastActivityAt = DateTime.UtcNow;

        db.Users.Add(user);
        await db.SaveChangesAsync();

        sessionCache.Set(user.Id, new SessionCacheEntry(true, false, sessionId, DateTime.UtcNow));

        // Self-archive must be blocked
        var selfArchive = await userService.ArchiveAsync(user.Id, requestUserId: user.Id);
        Assert.False(selfArchive.IsSuccess);

        // Manager archives user
        var archiveResult = await userService.ArchiveAsync(user.Id, requestUserId: managerId);
        Assert.True(archiveResult.IsSuccess);
        Assert.Null(sessionCache.Get(user.Id));

        var dbUser = await db.Users.FindAsync(user.Id);
        Assert.NotNull(dbUser);
        Assert.True(dbUser!.IsArchived);
        Assert.NotNull(dbUser.ArchivedAt);
        Assert.True(dbUser.IsDeactivated);
        Assert.False(dbUser.IsActive);
        Assert.Null(dbUser.RefreshToken);
        Assert.Null(dbUser.RefreshTokenExpiry);
        Assert.Null(dbUser.ActiveSessionId);
        Assert.Null(dbUser.LastActivityAt);

        var dtoResult = await userService.GetByIdAsync(user.Id);
        Assert.True(dtoResult.IsSuccess);
        Assert.Equal("Archived", dtoResult.Data!.AccountStatus);

        // Login blocked
        var loginResult = await authService.LoginAsync(new LoginDTO
        {
            Identifier = user.Email,
            Password = "Password123!"
        });
        Assert.False(loginResult.IsSuccess);

        // Activate, Deactivate, Update, and re-Archive blocked
        Assert.False((await userService.ActivateAsync(user.Id, managerId)).IsSuccess);
        Assert.False((await userService.DeactivateAsync(user.Id, managerId)).IsSuccess);
        Assert.False((await userService.ArchiveAsync(user.Id, managerId)).IsSuccess);
        Assert.False((await userService.UpdateAsync(user.Id, new UpdateUserDTO { FirstName = "Changed" }, managerId)).IsSuccess);
    }

    [Fact]
    public async Task GetAllAsync_StatusFilter_SeparatesActiveInactiveDeactivatedAndArchived()
    {
        var (db, userService, _, _, _, _) = CreateTestContext();

        var active = CreateTestUser("EMP-F-1", "f1@speedex.com", isActive: true, isDeactivated: false, isArchived: false);
        var inactive = CreateTestUser("EMP-F-2", "f2@speedex.com", isActive: false, isDeactivated: false, isArchived: false);
        var deactivated = CreateTestUser("EMP-F-3", "f3@speedex.com", isActive: false, isDeactivated: true, isArchived: false);
        var archived = CreateTestUser("EMP-F-4", "f4@speedex.com", isActive: false, isDeactivated: true, isArchived: true);

        db.Users.AddRange(active, inactive, deactivated, archived);
        await db.SaveChangesAsync();

        var activeRes = await userService.GetAllAsync(status: "Active");
        Assert.Single(activeRes.Data!.Items);
        Assert.Equal(active.Id, activeRes.Data.Items[0].Id);
        Assert.Equal("Active", activeRes.Data.Items[0].AccountStatus);

        var inactiveRes = await userService.GetAllAsync(status: "Inactive");
        Assert.Single(inactiveRes.Data!.Items);
        Assert.Equal(inactive.Id, inactiveRes.Data.Items[0].Id);
        Assert.Equal("Inactive", inactiveRes.Data.Items[0].AccountStatus);

        var deactivatedRes = await userService.GetAllAsync(status: "Deactivated");
        Assert.Single(deactivatedRes.Data!.Items);
        Assert.Equal(deactivated.Id, deactivatedRes.Data.Items[0].Id);
        Assert.Equal("Deactivated", deactivatedRes.Data.Items[0].AccountStatus);

        var archivedRes = await userService.GetAllAsync(status: "Archived");
        Assert.Single(archivedRes.Data!.Items);
        Assert.Equal(archived.Id, archivedRes.Data.Items[0].Id);
        Assert.Equal("Archived", archivedRes.Data.Items[0].AccountStatus);
    }

    [Fact]
    public async Task SecurityControls_ManagerOnlyOnArchiveEndpoint_AndUniformAntiEnumerationOnForgotPassword()
    {
        // SEC-01: UserController.Archive must have [Authorize(Policy = AuthorizationPolicies.ManagerOnly)]
        var archiveMethod = typeof(UserController).GetMethod(nameof(UserController.Archive));
        Assert.NotNull(archiveMethod);
        var authorizeAttr = archiveMethod!.GetCustomAttribute<AuthorizeAttribute>();
        Assert.NotNull(authorizeAttr);
        Assert.Equal(AuthorizationPolicies.ManagerOnly, authorizeAttr!.Policy);

        // SEC-09: ForgotPasswordAsync returns uniform anti-enumeration message for archived accounts
        var (db, _, authService, _, _, _) = CreateTestContext();
        var archivedUser = CreateTestUser("EMP-SEC-1", "sec.archived@speedex.com", isActive: false, isDeactivated: true, isArchived: true);
        db.Users.Add(archivedUser);
        await db.SaveChangesAsync();

        var archivedForgot = await authService.ForgotPasswordAsync(
            new ForgotPasswordDTO { Email = archivedUser.Email },
            "https://localhost:3000/reset-password");
        var nonexistentForgot = await authService.ForgotPasswordAsync(
            new ForgotPasswordDTO { Email = "does.not.exist@speedex.com" },
            "https://localhost:3000/reset-password");

        Assert.Equal(nonexistentForgot.IsSuccess, archivedForgot.IsSuccess);
        Assert.Equal(nonexistentForgot.Message, archivedForgot.Message);
    }

    [Fact]
    public async Task Performance_ParallelCompanionSync_RunsDmsAndFomsConcurrently()
    {
        var (db, userService, _, _, mockDms, mockFoms) = CreateTestContext();
        var user = CreateTestUser("EMP-PERF-1", "perf.sync@speedex.com");
        user.AllowedSystems = "STARS,DMS,FOMS";
        db.Users.Add(user);
        await db.SaveChangesAsync();

        // Measure overlap instead of wall-clock time: CI runner overhead made a < 280 ms
        // threshold flaky, while in-flight concurrency is deterministic.
        var inFlight = 0;
        var peak = 0;
        async Task<ApiResponseDTO<bool>> TrackedCall()
        {
            var now = Interlocked.Increment(ref inFlight);
            int seen;
            while (now > (seen = Volatile.Read(ref peak)) && Interlocked.CompareExchange(ref peak, now, seen) != seen) { }
            await Task.Delay(150);
            Interlocked.Decrement(ref inFlight);
            return ApiResponseDTO<bool>.Success(true);
        }

        mockDms.Setup(d => d.ProvisionEmployeeAsync(
            It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<List<string>>(), It.IsAny<string>()))
            .Returns(TrackedCall);

        mockFoms.Setup(f => f.ProvisionUserAsync(
            It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<decimal?>(), It.IsAny<DateTime?>(), It.IsAny<string>()))
            .Returns(TrackedCall);

        var result = await userService.DeactivateAsync(user.Id, Guid.NewGuid());

        Assert.True(result.IsSuccess);
        // Both companion syncs were in flight at the same time (sequential would peak at 1).
        Assert.Equal(2, peak);
    }

    [Fact]
    public async Task Performance_GetAllAsyncProjection_ExecutesCleanlyUnderBatchLoad()
    {
        var (db, userService, _, _, _, _) = CreateTestContext();

        var users = Enumerable.Range(1, 120).Select(i => CreateTestUser(
            employeeNumber: $"EMP-BATCH-{i:D3}",
            email: $"batch{i}@speedex.com",
            isActive: i % 3 == 0,
            isDeactivated: i % 3 == 1,
            isArchived: i % 6 == 1)).ToList();

        db.Users.AddRange(users);
        await db.SaveChangesAsync();

        var result = await userService.GetAllAsync(pageNumber: 1, pageSize: 120);
        Assert.True(result.IsSuccess);
        Assert.Equal(120, result.Data!.TotalCount);
        Assert.Equal(100, result.Data.Items.Count); // pageSize is capped at 100
        Assert.All(result.Data.Items, item => Assert.False(string.IsNullOrWhiteSpace(item.AccountStatus)));
    }
}
