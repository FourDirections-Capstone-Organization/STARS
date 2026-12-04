using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.Notifications;
using Backend.Modules.TaskManagement;
using Microsoft.EntityFrameworkCore;
using Moq;

namespace Backend.Tests.TaskManagement;

public class TaskTemplateServiceTests
{
    private static AppDbContext CreateDbContext()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(databaseName: Guid.NewGuid().ToString())
            .Options;
        return new AppDbContext(options);
    }

    private static TaskTemplateService CreateService(
        AppDbContext db,
        out Mock<IAuditLogService> auditMock)
    {
        var notifMock = new Mock<INotificationService>();
        auditMock = new Mock<IAuditLogService>();
        var roundRobinMock = new Mock<IRoundRobinAssignmentService>();
        return new TaskTemplateService(db, notifMock.Object, auditMock.Object, roundRobinMock.Object);
    }

    private static (User Creator, User Assignee, Department Dept) SeedBaseData(AppDbContext db)
    {
        var dept = new Department
        {
            Id = Guid.NewGuid(),
            Name = "Operations",
            IsActive = true
        };
        var creator = new User
        {
            Id = Guid.NewGuid(),
            FirstName = "Alice",
            LastName = "Coordinator",
            Email = "alice@stars.test",
            EmployeeNumber = "EMP-001",
            Role = UserRole.Coordinator,
            IsActive = true,
            IsDeactivated = false,
            DepartmentId = dept.Id
        };
        var assignee = new User
        {
            Id = Guid.NewGuid(),
            FirstName = "Bob",
            LastName = "Encoder",
            Email = "bob@stars.test",
            EmployeeNumber = "EMP-002",
            Role = UserRole.Encoder,
            IsActive = true,
            IsDeactivated = false,
            DepartmentId = dept.Id
        };

        db.Departments.Add(dept);
        db.Users.AddRange(creator, assignee);
        db.SaveChanges();
        return (creator, assignee, dept);
    }

    [Fact]
    public async System.Threading.Tasks.Task GetAllAsync_ProjectsAndPaginatesCorrectly()
    {
        using var db = CreateDbContext();
        var (creator, assignee, dept) = SeedBaseData(db);
        var service = CreateService(db, out _);

        for (int i = 1; i <= 5; i++)
        {
            db.TaskTemplates.Add(new TaskTemplate
            {
                Id = Guid.NewGuid(),
                TemplateName = $"Template {i}",
                DefaultTitle = $"Title {i}",
                DefaultDescription = $"Desc {i}",
                DefaultPriorityLevel = PriorityLevel.High,
                DefaultClassification = default,
                DefaultAssignmentScope = AssignmentScope.Department,
                DefaultAssigneeId = assignee.Id,
                DefaultDepartmentId = dept.Id,
                RecurrenceRule = RecurrenceRule.Weekly,
                RecurrenceStartDate = DateTime.UtcNow.Date,
                NextGenerationDate = DateTime.UtcNow.Date.AddDays(7),
                IsActive = true,
                CreatedById = creator.Id,
                CreatedAt = DateTime.UtcNow.AddMinutes(i)
            });
        }
        await db.SaveChangesAsync();

        var page1 = await service.GetAllAsync(pageNumber: 1, pageSize: 2);
        Assert.True(page1.IsSuccess);
        Assert.NotNull(page1.Data);
        Assert.Equal(5, page1.Data.TotalCount);
        Assert.Equal(2, page1.Data.Items.Count);
        Assert.Equal("Template 5", page1.Data.Items[0].TemplateName);
        Assert.Equal("Bob Encoder", page1.Data.Items[0].DefaultAssigneeName);
        Assert.Equal("Operations", page1.Data.Items[0].DefaultDepartmentName);
        Assert.Equal("Alice Coordinator", page1.Data.Items[0].CreatedByName);
    }

    [Fact]
    public async System.Threading.Tasks.Task GetByIdAsync_ReturnsProjectedDto_AndNotFoundWhenMissing()
    {
        using var db = CreateDbContext();
        var (creator, assignee, dept) = SeedBaseData(db);
        var service = CreateService(db, out _);

        var template = new TaskTemplate
        {
            Id = Guid.NewGuid(),
            TemplateName = "Daily Sync",
            DefaultTitle = "Sync Title",
            DefaultDescription = "Sync Desc",
            DefaultPriorityLevel = PriorityLevel.Medium,
            DefaultClassification = default,
            DefaultAssignmentScope = AssignmentScope.Department,
            DefaultAssigneeId = assignee.Id,
            DefaultDepartmentId = dept.Id,
            RecurrenceRule = RecurrenceRule.Daily,
            RecurrenceStartDate = DateTime.UtcNow.Date,
            NextGenerationDate = DateTime.UtcNow.Date.AddDays(1),
            IsActive = true,
            CreatedById = creator.Id,
            CreatedAt = DateTime.UtcNow
        };
        db.TaskTemplates.Add(template);
        await db.SaveChangesAsync();

        var found = await service.GetByIdAsync(template.Id);
        Assert.True(found.IsSuccess);
        Assert.NotNull(found.Data);
        Assert.Equal("Daily Sync", found.Data.TemplateName);
        Assert.Equal("Bob Encoder", found.Data.DefaultAssigneeName);
        Assert.Equal("Operations", found.Data.DefaultDepartmentName);
        Assert.Equal("Alice Coordinator", found.Data.CreatedByName);

        var missing = await service.GetByIdAsync(Guid.NewGuid());
        Assert.False(missing.IsSuccess);
        Assert.Equal("Template not found", missing.Message);
    }

    [Fact]
    public async System.Threading.Tasks.Task UpdateAsync_PartialUpdateAndClearingAssigneeDepartment()
    {
        using var db = CreateDbContext();
        var (creator, assignee, dept) = SeedBaseData(db);
        var service = CreateService(db, out var auditMock);

        var template = new TaskTemplate
        {
            Id = Guid.NewGuid(),
            TemplateName = "Initial Name",
            DefaultTitle = "Initial Title",
            DefaultDescription = "Initial Desc",
            DefaultPriorityLevel = PriorityLevel.Low,
            DefaultClassification = default,
            DefaultAssignmentScope = AssignmentScope.Department,
            DefaultAssigneeId = assignee.Id,
            DefaultDepartmentId = dept.Id,
            RecurrenceRule = RecurrenceRule.Monthly,
            RecurrenceStartDate = DateTime.UtcNow.Date,
            NextGenerationDate = DateTime.UtcNow.Date.AddMonths(1),
            IsActive = true,
            CreatedById = creator.Id,
            CreatedAt = DateTime.UtcNow
        };
        db.TaskTemplates.Add(template);
        await db.SaveChangesAsync();

        var updateDto = new UpdateTaskTemplateDTO
        {
            TemplateName = "Updated Name",
            ClearDefaultAssignee = true,
            ClearDefaultDepartment = true
        };

        var result = await service.UpdateAsync(template.Id, updateDto);
        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data);
        Assert.Equal("Updated Name", result.Data.TemplateName);
        Assert.Null(result.Data.DefaultAssigneeId);
        Assert.Null(result.Data.DefaultAssigneeName);
        Assert.Null(result.Data.DefaultDepartmentId);
        Assert.Null(result.Data.DefaultDepartmentName);
        Assert.Equal("Alice Coordinator", result.Data.CreatedByName);

        auditMock.Verify(a => a.LogAsync(
            creator.Id,
            AuditActionType.Update,
            "TaskTemplate",
            template.Id,
            null,
            It.IsAny<string>(),
            "TaskManagement",
            It.IsAny<string?>(),
            It.IsAny<string?>()), Times.Once);
    }

    [Fact]
    public async System.Threading.Tasks.Task DeleteAsync_RemovesExistingTemplateAndLogsAudit_ReturnsFailureWhenMissing()
    {
        using var db = CreateDbContext();
        var (creator, _, _) = SeedBaseData(db);
        var service = CreateService(db, out var auditMock);

        var template = new TaskTemplate
        {
            Id = Guid.NewGuid(),
            TemplateName = "To Delete",
            DefaultTitle = "Title",
            DefaultDescription = "Desc",
            DefaultPriorityLevel = PriorityLevel.High,
            DefaultClassification = default,
            DefaultAssignmentScope = AssignmentScope.Department,
            RecurrenceRule = RecurrenceRule.Weekly,
            RecurrenceStartDate = DateTime.UtcNow.Date,
            NextGenerationDate = DateTime.UtcNow.Date.AddDays(7),
            IsActive = true,
            CreatedById = creator.Id,
            CreatedAt = DateTime.UtcNow
        };
        db.TaskTemplates.Add(template);
        await db.SaveChangesAsync();

        var deleteResult = await service.DeleteAsync(template.Id, creator.Id);
        Assert.True(deleteResult.IsSuccess);
        Assert.True(deleteResult.Data);
        Assert.Null(await db.TaskTemplates.FindAsync(template.Id));

        auditMock.Verify(a => a.LogAsync(
            creator.Id,
            AuditActionType.Delete,
            "TaskTemplate",
            template.Id,
            null,
            It.Is<string>(s => s.Contains("To Delete")),
            "TaskManagement",
            null,
            null), Times.Once);

        var missingResult = await service.DeleteAsync(Guid.NewGuid(), creator.Id);
        Assert.False(missingResult.IsSuccess);
        Assert.Equal("Template not found", missingResult.Message);
    }
}
