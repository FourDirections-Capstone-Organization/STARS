using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Backend.Data;
using Backend.Models;
using Backend.Models.Enums;
using Backend.Modules.TaskManagement;
using Xunit;
using Task = System.Threading.Tasks.Task;

namespace Backend.Tests.AuditLogging;

/// <summary>
/// Entries saved without a description get a generated one. It must read as plain text and never
/// expose the target record's database primary key (EC-1 of the stakeholder cleanup plan).
/// </summary>
public class AuditLogFallbackDescriptionTests : IDisposable
{
    private readonly AppDbContext _db =
        new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase(Guid.NewGuid().ToString()).Options);

    public void Dispose() => _db.Dispose();

    [Theory]
    [InlineData(AuditActionType.Create, "Jamie Reyes created new task")]
    [InlineData(AuditActionType.Update, "Jamie Reyes updated task")]
    [InlineData(AuditActionType.Delete, "Jamie Reyes deleted task")]
    [InlineData(AuditActionType.Upload, "Jamie Reyes uploaded attachment for task")]
    public async Task EmptyDescription_FallbackOmitsTargetEntityPrimaryKey(AuditActionType action, string expected)
    {
        var user = new User { Id = Guid.NewGuid(), EmployeeNumber = "AL-0001", Email = "jamie.reyes@speedex.test", FirstName = "Jamie", LastName = "Reyes" };
        var targetId = Guid.NewGuid();
        var entry = new AuditLog
        {
            UserId = user.Id,
            ActionType = action,
            TargetEntity = "Task",
            TargetEntityId = targetId,
            Description = string.Empty,
            Module = "TaskManagement"
        };
        _db.Users.Add(user);
        _db.AuditLogs.Add(entry);
        await _db.SaveChangesAsync();

        var result = await new AuditLogService(_db, NullLogger<AuditLogService>.Instance).GetByIdAsync(entry.Id);

        Assert.True(result.IsSuccess, result.Message);
        Assert.Equal(expected, result.Data!.Description);
        Assert.DoesNotContain(targetId.ToString()[..8], result.Data.Description);
        Assert.DoesNotContain("(#", result.Data.Description);
    }
}
