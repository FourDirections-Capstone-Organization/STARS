using Backend.Data;
using Backend.Models;
using Backend.Models.Enums;
using Backend.Modules.Notifications;
using Backend.Modules.TaskManagement;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using Xunit;

namespace Backend.Tests.Notifications;

public class AnnouncementArchiveAndExpiryTests
{
    private static AppDbContext CreateDb()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"AnnouncementTests_{Guid.NewGuid()}")
            .Options;
        return new AppDbContext(options);
    }

    private static AnnouncementService CreateService(AppDbContext db) =>
        new(
            db,
            new Mock<INotificationService>().Object,
            new Mock<IAuditLogService>().Object,
            NullLogger<AnnouncementService>.Instance);

    [Fact]
    public async System.Threading.Tasks.Task GetActiveAsync_ExcludesExpiredAndGloballyArchivedAnnouncements()
    {
        using var db = CreateDb();
        var coordinator = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "COORD-1",
            FirstName = "Coord",
            LastName = "One",
            Email = "coord1@example.com",
            Role = UserRole.Coordinator,
            IsActive = true
        };
        db.Users.Add(coordinator);

        var active = new Announcement
        {
            Id = Guid.NewGuid(),
            Title = "Active Notice",
            Content = "Still active",
            EffectiveDate = DateTime.UtcNow.AddDays(-1),
            ExpiryDate = DateTime.UtcNow.AddDays(5),
            IsPublic = true,
            IsPublished = true,
            IsArchived = false,
            CreatedById = coordinator.Id
        };
        var expired = new Announcement
        {
            Id = Guid.NewGuid(),
            Title = "Expired Notice",
            Content = "Already expired",
            EffectiveDate = DateTime.UtcNow.AddDays(-10),
            ExpiryDate = DateTime.UtcNow.AddDays(-1),
            IsPublic = true,
            IsPublished = true,
            IsArchived = false,
            CreatedById = coordinator.Id
        };
        var archived = new Announcement
        {
            Id = Guid.NewGuid(),
            Title = "Archived To All Notice",
            Content = "Archived globally",
            EffectiveDate = DateTime.UtcNow.AddDays(-1),
            ExpiryDate = DateTime.UtcNow.AddDays(5),
            IsPublic = true,
            IsPublished = true,
            IsArchived = true,
            ArchivedAt = DateTime.UtcNow,
            CreatedById = coordinator.Id
        };

        db.Announcements.AddRange(active, expired, archived);
        await db.SaveChangesAsync();

        var service = CreateService(db);
        var res = await service.GetActiveAsync("Employee", Guid.NewGuid());

        Assert.True(res.IsSuccess);
        Assert.NotNull(res.Data);
        var item = Assert.Single(res.Data!);
        Assert.Equal(active.Id, item.Id);
    }

    [Fact]
    public async System.Threading.Tasks.Task ArchiveToAllAsync_AllowsCoordinatorAndManager_RejectsEmployee()
    {
        using var db = CreateDb();
        var employee = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "EMP-1",
            FirstName = "Emp",
            LastName = "One",
            Email = "emp1@example.com",
            Role = UserRole.Dispatcher,
            IsActive = true
        };
        var manager = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "MGR-1",
            FirstName = "Mgr",
            LastName = "One",
            Email = "mgr1@example.com",
            Role = UserRole.Manager,
            IsActive = true
        };
        var announcement = new Announcement
        {
            Id = Guid.NewGuid(),
            Title = "Notice to Archive",
            Content = "Body",
            EffectiveDate = DateTime.UtcNow.AddDays(-1),
            ExpiryDate = DateTime.UtcNow.AddDays(3),
            IsPublic = true,
            IsPublished = true,
            CreatedById = manager.Id
        };
        db.Users.AddRange(employee, manager);
        db.Announcements.Add(announcement);
        await db.SaveChangesAsync();

        var service = CreateService(db);

        var empResult = await service.ArchiveToAllAsync(announcement.Id, employee.Id);
        Assert.False(empResult.IsSuccess);

        var mgrResult = await service.ArchiveToAllAsync(announcement.Id, manager.Id);
        Assert.True(mgrResult.IsSuccess);

        var updated = await db.Announcements.FindAsync(announcement.Id);
        Assert.NotNull(updated);
        Assert.True(updated!.IsArchived);
        Assert.NotNull(updated.ArchivedAt);
    }
}
