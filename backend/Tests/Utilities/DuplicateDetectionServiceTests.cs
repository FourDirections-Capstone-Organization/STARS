using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Moq;
using Backend.Controllers;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.FomsIntegration;
using Backend.Modules.Notifications;
using Backend.Modules.TaskManagement;
using Backend.Modules.Utilities;
using Xunit;
using BackendTask = Backend.Models.Task;
using Task = System.Threading.Tasks.Task;
using TaskStatus = Backend.Models.Enums.TaskStatus;

namespace Backend.Tests.Utilities;

/// <summary>
/// Defect #94: duplicate detection must ignore DMS/FOMS integration rows for regular STARS
/// tasks, match record-keyed integration tasks by exact key only, and never be tripped by
/// hidden staging placeholders.
/// </summary>
public class DuplicateDetectionServiceTests
{
    private const string BoilerplateDesc = "Deliver the package to the recipient and collect the signed receiving copy.";

    private static AppDbContext CreateDb()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .Options;
        return new AppDbContext(options);
    }

    private static User NewUser(string first = "Ana", string last = "Reyes") => new()
    {
        Id = Guid.NewGuid(),
        EmployeeNumber = "EMP-" + Guid.NewGuid().ToString("N")[..6],
        Email = Guid.NewGuid().ToString("N")[..8] + "@speedex.com",
        PasswordHash = "hash",
        FirstName = first,
        LastName = last,
        Role = UserRole.Coordinator,
        IsActive = true
    };

    private static BackendTask AddTask(
        AppDbContext db, User creator, string title, string desc,
        TaskStatus status = TaskStatus.InProgress, bool assigned = true)
    {
        var task = new BackendTask
        {
            Id = Guid.NewGuid(),
            TaskNumber = "TASK-" + Guid.NewGuid().ToString("N")[..6],
            Title = title,
            Description = desc,
            CreatedById = creator.Id,
            Deadline = DateTime.UtcNow.AddDays(3),
            Status = status,
            PriorityLevel = PriorityLevel.High,
            CreatedAt = DateTime.UtcNow
        };
        db.Tasks.Add(task);
        if (assigned)
        {
            db.TaskAssignments.Add(new TaskAssignment
            {
                TaskId = task.Id,
                AssignedUserId = creator.Id,
                AssignedAt = DateTime.UtcNow
            });
        }
        return task;
    }

    private static BackendTask AddDmsTask(AppDbContext db, User u, string? waybill, int? orderId,
        TaskStatus status = TaskStatus.InProgress, bool assigned = true)
    {
        var t = AddTask(db, u, $"[Pre-Delivery] Delivery to Juan Cruz - Waybill {waybill ?? orderId?.ToString()}",
            BoilerplateDesc, status, assigned);
        db.TaskDeliveryDetails.Add(new TaskDeliveryDetail
        {
            TaskId = t.Id,
            RecipientName = "Juan Cruz",
            RecipientContact = "0917",
            DeliveryAddress = "1 Main St",
            Area = "NCR",
            PackageDescription = "Box",
            DmsWaybillNo = waybill,
            DmsOrderId = orderId
        });
        return t;
    }

    private static BackendTask AddEndorsementTask(AppDbContext db, User u, string invoice,
        TaskStatus status = TaskStatus.InProgress, bool assigned = true)
    {
        var t = AddTask(db, u, $"[FOMS Endorsement] Invoice {invoice} - Acme Corp",
            "Endorse the invoice to the client and obtain the signed receiving copy.", status, assigned);
        db.TaskFomsInvoiceDetails.Add(new TaskFomsInvoiceDetail
        {
            TaskId = t.Id,
            InvoiceNumber = invoice,
            ClientName = "Acme Corp"
        });
        return t;
    }

    private static BackendTask AddLiquidationTask(AppDbContext db, User u, string requestId,
        string correctionStatus = "PendingCorrection", TaskStatus status = TaskStatus.InProgress, bool assigned = true)
    {
        var t = AddTask(db, u, $"[Liquidation Correction] {requestId} - Maria Santos",
            "Correct the liquidation receipts and resubmit to finance.", status, assigned);
        db.TaskFomsLiquidationDetails.Add(new TaskFomsLiquidationDetail
        {
            TaskId = t.Id,
            RequestId = requestId,
            Requester = "Maria Santos",
            CorrectionStatus = correctionStatus
        });
        return t;
    }

    private static BackendTask AddCollectionTask(AppDbContext db, User u, string invoice,
        TaskStatus status = TaskStatus.InProgress, bool assigned = true)
    {
        var t = AddTask(db, u, $"[Collection Follow-up] Invoice {invoice} - Acme Corp",
            "Follow up on the overdue payment with the client account.", status, assigned);
        db.TaskFomsCollectionDetails.Add(new TaskFomsCollectionDetail
        {
            TaskId = t.Id,
            InvoiceNumber = invoice,
            ClientAccountId = "ACC-1",
            ClientName = "Acme Corp"
        });
        return t;
    }

    // ── Edge Case 1: STARS task vs active DMS/FOMS tasks ──

    [Fact]
    public async Task RegularStarsTask_IgnoresActiveDmsAndFomsTasks()
    {
        using var db = CreateDb();
        var u = NewUser();
        db.Users.Add(u);
        var dms = AddDmsTask(db, u, "WB-2026-000001", 11);
        var end = AddEndorsementTask(db, u, "INV-1");
        var liq = AddLiquidationTask(db, u, "LQ-1");
        var col = AddCollectionTask(db, u, "INV-2");
        await db.SaveChangesAsync();

        var svc = new DuplicateDetectionService(db);

        foreach (var t in new[] { dms, end, liq, col })
        {
            var result = await svc.CheckForDuplicatesAsync(t.Title, t.Description);
            Assert.False(result.Data!.HasDuplicates);
            Assert.Equal(0, result.Data.MatchCount);
        }
    }

    [Fact]
    public async Task FomsClientSource_UsesStarsScopeAndIgnoresIntegrationTasks()
    {
        using var db = CreateDb();
        var u = NewUser();
        db.Users.Add(u);
        var end = AddEndorsementTask(db, u, "INV-1");
        var regular = AddTask(db, u, "Review client account standing", "Quarterly review of the client account standing.");
        await db.SaveChangesAsync();

        var svc = new DuplicateDetectionService(db);

        var vsIntegration = await svc.CheckForDuplicatesAsync(end.Title, end.Description, null, "foms_client", "ACC-1");
        Assert.False(vsIntegration.Data!.HasDuplicates);

        var vsRegular = await svc.CheckForDuplicatesAsync(regular.Title, regular.Description, null, "foms_client", "ACC-1");
        Assert.True(vsRegular.Data!.HasDuplicates);
    }

    // ── Edge Case 2: AwaitingTask liquidation staging row ──

    [Fact]
    public async Task Liquidation_AwaitingTaskStagingRow_IsNotADuplicate()
    {
        using var db = CreateDb();
        var u = NewUser();
        db.Users.Add(u);
        AddLiquidationTask(db, u, "LQ-77", correctionStatus: "AwaitingTask", status: TaskStatus.NotStarted, assigned: false);
        await db.SaveChangesAsync();

        var svc = new DuplicateDetectionService(db);
        var result = await svc.CheckForDuplicatesAsync(
            "[Liquidation Correction] LQ-77 - Maria Santos", "Correct the liquidation receipts and resubmit to finance.",
            null, "foms_liquidation", "LQ-77");

        Assert.False(result.Data!.HasDuplicates);
    }

    [Fact]
    public async Task Liquidation_AwaitingTaskRow_EvenIfAssigned_IsNotADuplicate()
    {
        using var db = CreateDb();
        var u = NewUser();
        db.Users.Add(u);
        AddLiquidationTask(db, u, "LQ-78", correctionStatus: "AwaitingTask", assigned: true);
        await db.SaveChangesAsync();

        var svc = new DuplicateDetectionService(db);
        var result = await svc.CheckForDuplicatesAsync("x", null, null, "foms_liquidation", "LQ-78");

        Assert.False(result.Data!.HasDuplicates);
    }

    [Fact]
    public async Task GenerateUniqueTaskTitle_IgnoresAwaitingTaskAndUnassignedStagingRows()
    {
        using var db = CreateDb();
        var u = NewUser();
        db.Users.Add(u);
        var liq = AddLiquidationTask(db, u, "LQ-9", "AwaitingTask", TaskStatus.NotStarted, assigned: false);
        var end = AddEndorsementTask(db, u, "INV-9", TaskStatus.NotStarted, assigned: false);
        var col = AddCollectionTask(db, u, "INV-10", TaskStatus.NotStarted, assigned: false);
        var cancelled = AddTask(db, u, "Cancelled Title", "d", TaskStatus.Cancelled);
        await db.SaveChangesAsync();

        var service = CreateTaskService(db);

        Assert.Equal(liq.Title, await service.GenerateUniqueTaskTitleAsync(liq.Title));
        Assert.Equal(end.Title, await service.GenerateUniqueTaskTitleAsync(end.Title));
        Assert.Equal(col.Title, await service.GenerateUniqueTaskTitleAsync(col.Title));
        Assert.Equal("Cancelled Title", await service.GenerateUniqueTaskTitleAsync("Cancelled Title"));
    }

    [Fact]
    public async Task GenerateUniqueTaskTitle_StillIncrementsForRealActiveTask()
    {
        using var db = CreateDb();
        var u = NewUser();
        db.Users.Add(u);
        var end = AddEndorsementTask(db, u, "INV-11"); // assigned, in progress
        AddTask(db, u, "Sort parcels", "d");
        await db.SaveChangesAsync();

        var service = CreateTaskService(db);

        Assert.Equal(end.Title + " 1", await service.GenerateUniqueTaskTitleAsync(end.Title));
        Assert.Equal("Sort parcels 1", await service.GenerateUniqueTaskTitleAsync("Sort parcels"));
    }

    // ── Edge Case 3: unassigned endorsement / collection staging rows ──

    [Fact]
    public async Task Endorsement_UnassignedStagingRow_IsNotADuplicate()
    {
        using var db = CreateDb();
        var u = NewUser();
        db.Users.Add(u);
        var staging = AddEndorsementTask(db, u, "INV-20", TaskStatus.NotStarted, assigned: false);
        await db.SaveChangesAsync();

        var svc = new DuplicateDetectionService(db);
        var result = await svc.CheckForDuplicatesAsync(staging.Title, staging.Description, null, "foms_endorsement", "INV-20");

        Assert.False(result.Data!.HasDuplicates);
    }

    [Fact]
    public async Task Collection_UnassignedStagingRow_IsNotADuplicate()
    {
        using var db = CreateDb();
        var u = NewUser();
        db.Users.Add(u);
        var staging = AddCollectionTask(db, u, "INV-21", TaskStatus.NotStarted, assigned: false);
        await db.SaveChangesAsync();

        var svc = new DuplicateDetectionService(db);
        var result = await svc.CheckForDuplicatesAsync(staging.Title, staging.Description, null, "foms_collection", "INV-21");

        Assert.False(result.Data!.HasDuplicates);
    }

    [Fact]
    public async Task Dms_UnassignedStagingRow_IsNotADuplicate()
    {
        using var db = CreateDb();
        var u = NewUser();
        db.Users.Add(u);
        AddDmsTask(db, u, "WB-1", 5, TaskStatus.NotStarted, assigned: false);
        await db.SaveChangesAsync();

        var svc = new DuplicateDetectionService(db);
        var result = await svc.CheckForDuplicatesAsync("t", null, null, "dms_pre_delivery", "WB-1", 5);

        Assert.False(result.Data!.HasDuplicates);
    }

    [Fact]
    public async Task ExcludeTaskId_SkipsTheTaskBeingLinked()
    {
        using var db = CreateDb();
        var u = NewUser();
        db.Users.Add(u);
        var existing = AddEndorsementTask(db, u, "INV-22");
        await db.SaveChangesAsync();

        var svc = new DuplicateDetectionService(db);

        var excluded = await svc.CheckForDuplicatesAsync("t", null, existing.Id, "foms_endorsement", "INV-22");
        Assert.False(excluded.Data!.HasDuplicates);

        var notExcluded = await svc.CheckForDuplicatesAsync("t", null, null, "foms_endorsement", "INV-22");
        Assert.True(notExcluded.Data!.HasDuplicates);
    }

    [Fact]
    public async Task LinkTaskToEndorsement_RemovesOrphanedUnassignedPlaceholder()
    {
        using var db = CreateDb();
        var u = NewUser();
        db.Users.Add(u);
        var placeholder = AddEndorsementTask(db, u, "INV-30", TaskStatus.NotStarted, assigned: false);
        var real = AddTask(db, u, "[FOMS Endorsement] Invoice INV-30 - Acme Corp", "Real operational task");
        await db.SaveChangesAsync();

        var controller = CreateFomsController(db);
        var response = await controller.LinkTaskToEndorsement(new LinkEndorsementTaskDTO
        {
            TaskId = real.Id,
            InvoiceNumber = "INV-30"
        });

        Assert.IsType<OkObjectResult>(response);
        Assert.Null(await db.Tasks.FindAsync(placeholder.Id));
        Assert.NotNull(await db.Tasks.FindAsync(real.Id));
        var detail = await db.TaskFomsInvoiceDetails.SingleAsync(d => d.InvoiceNumber == "INV-30");
        Assert.Equal(real.Id, detail.TaskId);
    }

    [Fact]
    public async Task LinkTaskToEndorsement_KeepsPlaceholderThatAlreadyHasAssignments()
    {
        using var db = CreateDb();
        var u = NewUser();
        db.Users.Add(u);
        var worked = AddEndorsementTask(db, u, "INV-31", TaskStatus.NotStarted, assigned: true);
        var real = AddTask(db, u, "Another task", "desc");
        await db.SaveChangesAsync();

        var controller = CreateFomsController(db);
        await controller.LinkTaskToEndorsement(new LinkEndorsementTaskDTO { TaskId = real.Id, InvoiceNumber = "INV-31" });

        Assert.NotNull(await db.Tasks.FindAsync(worked.Id));
    }

    // ── Edge Case 4: cross-record boilerplate isolation ──

    [Fact]
    public async Task Dms_DifferentWaybillWithSameBoilerplate_IsNotADuplicate()
    {
        using var db = CreateDb();
        var u = NewUser();
        db.Users.Add(u);
        var existing = AddDmsTask(db, u, "WB-2026-000001", 1);
        await db.SaveChangesAsync();

        var svc = new DuplicateDetectionService(db);
        var result = await svc.CheckForDuplicatesAsync(
            existing.Title.Replace("000001", "000002"), existing.Description,
            null, "dms_pre_delivery", "WB-2026-000002", 2);

        Assert.False(result.Data!.HasDuplicates);
    }

    [Fact]
    public async Task Foms_DifferentInvoiceOrRequestId_IsNotADuplicate()
    {
        using var db = CreateDb();
        var u = NewUser();
        db.Users.Add(u);
        AddEndorsementTask(db, u, "INV-100");
        AddLiquidationTask(db, u, "LQ-100");
        AddCollectionTask(db, u, "INV-100");
        await db.SaveChangesAsync();

        var svc = new DuplicateDetectionService(db);

        Assert.False((await svc.CheckForDuplicatesAsync("t", null, null, "foms_endorsement", "INV-200")).Data!.HasDuplicates);
        Assert.False((await svc.CheckForDuplicatesAsync("t", null, null, "foms_liquidation", "LQ-200")).Data!.HasDuplicates);
        Assert.False((await svc.CheckForDuplicatesAsync("t", null, null, "foms_collection", "INV-200")).Data!.HasDuplicates);
    }

    [Fact]
    public async Task RecordKeyedSource_WithoutKey_ReturnsNoDuplicates()
    {
        using var db = CreateDb();
        var u = NewUser();
        db.Users.Add(u);
        AddEndorsementTask(db, u, "INV-1");
        await db.SaveChangesAsync();

        var svc = new DuplicateDetectionService(db);
        foreach (var source in new[] { "dms_pre_delivery", "foms_endorsement", "foms_liquidation", "foms_collection" })
        {
            var result = await svc.CheckForDuplicatesAsync("t", null, null, source, "   ");
            Assert.False(result.Data!.HasDuplicates);
        }
    }

    // ── Edge Case 5: true integration duplicates are still caught ──

    [Fact]
    public async Task Dms_SameActiveAssignedWaybill_IsDuplicateAt100Percent()
    {
        using var db = CreateDb();
        var u = NewUser();
        db.Users.Add(u);
        var existing = AddDmsTask(db, u, "WB-2026-000001", 1);
        await db.SaveChangesAsync();

        var svc = new DuplicateDetectionService(db);
        var result = await svc.CheckForDuplicatesAsync("t", null, null, "dms_pre_delivery", "  wb-2026-000001 ", 1);

        Assert.True(result.Data!.HasDuplicates);
        var match = Assert.Single(result.Data.Matches);
        Assert.Equal(existing.Id, match.TaskId);
        Assert.Equal(100.0, match.SimilarityPercentage);
    }

    [Fact]
    public async Task Foms_SameActiveAssignedKeys_AreDuplicates()
    {
        using var db = CreateDb();
        var u = NewUser();
        db.Users.Add(u);
        var end = AddEndorsementTask(db, u, "INV-300");
        var liq = AddLiquidationTask(db, u, "LQ-300");
        var col = AddCollectionTask(db, u, "INV-301");
        await db.SaveChangesAsync();

        var svc = new DuplicateDetectionService(db);

        var e = await svc.CheckForDuplicatesAsync("t", null, null, "foms_endorsement", "inv-300");
        Assert.Equal(end.Id, Assert.Single(e.Data!.Matches).TaskId);
        Assert.Equal(100.0, e.Data.Matches[0].SimilarityPercentage);

        var l = await svc.CheckForDuplicatesAsync("t", null, null, "foms_liquidation", "LQ-300");
        Assert.Equal(liq.Id, Assert.Single(l.Data!.Matches).TaskId);

        var c = await svc.CheckForDuplicatesAsync("t", null, null, "foms_collection", "INV-301");
        Assert.Equal(col.Id, Assert.Single(c.Data!.Matches).TaskId);
    }

    // ── Edge Case 6: completed & cancelled never match ──

    [Fact]
    public async Task CompletedAndCancelledTasks_NeverTriggerDuplicates()
    {
        using var db = CreateDb();
        var u = NewUser();
        db.Users.Add(u);
        var doneRegular = AddTask(db, u, "Sort morning parcels", "Daily sorting of parcels", TaskStatus.Completed);
        var cancelledRegular = AddTask(db, u, "Sort morning parcels", "Daily sorting of parcels", TaskStatus.Cancelled);
        AddDmsTask(db, u, "WB-C", 90, TaskStatus.Completed);
        AddDmsTask(db, u, "WB-X", 91, TaskStatus.Cancelled);
        AddEndorsementTask(db, u, "INV-C", TaskStatus.Completed);
        AddEndorsementTask(db, u, "INV-X", TaskStatus.Cancelled);
        AddLiquidationTask(db, u, "LQ-C", status: TaskStatus.Completed);
        AddLiquidationTask(db, u, "LQ-X", status: TaskStatus.Cancelled);
        AddCollectionTask(db, u, "INV-CC", TaskStatus.Completed);
        AddCollectionTask(db, u, "INV-CX", TaskStatus.Cancelled);
        await db.SaveChangesAsync();

        var svc = new DuplicateDetectionService(db);

        Assert.False((await svc.CheckForDuplicatesAsync(doneRegular.Title, doneRegular.Description)).Data!.HasDuplicates);
        Assert.False((await svc.CheckForDuplicatesAsync(cancelledRegular.Title, cancelledRegular.Description)).Data!.HasDuplicates);
        Assert.False((await svc.CheckForDuplicatesAsync("t", null, null, "dms_pre_delivery", "WB-C", 90)).Data!.HasDuplicates);
        Assert.False((await svc.CheckForDuplicatesAsync("t", null, null, "dms_pre_delivery", "WB-X", 91)).Data!.HasDuplicates);
        Assert.False((await svc.CheckForDuplicatesAsync("t", null, null, "foms_endorsement", "INV-C")).Data!.HasDuplicates);
        Assert.False((await svc.CheckForDuplicatesAsync("t", null, null, "foms_endorsement", "INV-X")).Data!.HasDuplicates);
        Assert.False((await svc.CheckForDuplicatesAsync("t", null, null, "foms_liquidation", "LQ-C")).Data!.HasDuplicates);
        Assert.False((await svc.CheckForDuplicatesAsync("t", null, null, "foms_liquidation", "LQ-X")).Data!.HasDuplicates);
        Assert.False((await svc.CheckForDuplicatesAsync("t", null, null, "foms_collection", "INV-CC")).Data!.HasDuplicates);
        Assert.False((await svc.CheckForDuplicatesAsync("t", null, null, "foms_collection", "INV-CX")).Data!.HasDuplicates);
    }

    // ── Edge Case 7: STARS-to-STARS duplicates still work, with enriched fields ──

    [Fact]
    public async Task RegularStarsDuplicate_ReturnsEnrichedMatch()
    {
        using var db = CreateDb();
        var u = NewUser("Ana", "Reyes");
        db.Users.Add(u);
        var existing = AddTask(db, u, "Sort morning parcels", "Daily sorting of parcels at the hub");
        await db.SaveChangesAsync();

        var svc = new DuplicateDetectionService(db);
        var result = await svc.CheckForDuplicatesAsync("Sort morning parcels", "Daily sorting of parcels at the hub");

        Assert.True(result.Data!.HasDuplicates);
        var m = Assert.Single(result.Data.Matches);
        Assert.Equal(existing.Id, m.TaskId);
        Assert.Equal(existing.TaskNumber, m.TaskNumber);
        Assert.Equal("Daily sorting of parcels at the hub", m.Description);
        Assert.Equal(existing.Deadline, m.Deadline);
        Assert.Equal("High", m.Priority);
        Assert.Equal("Ana Reyes", m.AssigneeName);
        Assert.Equal("In Progress", m.Status);
        Assert.Equal(100.0, m.SimilarityPercentage);
    }

    [Fact]
    public async Task RegularStarsTask_DissimilarTitle_IsNotADuplicate_AndExcludeTaskIdIsHonored()
    {
        using var db = CreateDb();
        var u = NewUser();
        db.Users.Add(u);
        var existing = AddTask(db, u, "Sort morning parcels", "Daily sorting of parcels at the hub");
        await db.SaveChangesAsync();

        var svc = new DuplicateDetectionService(db);

        Assert.False((await svc.CheckForDuplicatesAsync("Repair conveyor belt", "Maintenance of the belt")).Data!.HasDuplicates);
        Assert.False((await svc.CheckForDuplicatesAsync(existing.Title, existing.Description, existing.Id)).Data!.HasDuplicates);
    }

    [Fact]
    public async Task RegularStarsTask_NullDescription_DoesNotThrow()
    {
        using var db = CreateDb();
        var u = NewUser();
        db.Users.Add(u);
        AddTask(db, u, "Sort morning parcels", "Daily sorting");
        await db.SaveChangesAsync();

        var svc = new DuplicateDetectionService(db);
        var result = await svc.CheckForDuplicatesAsync("Sort morning parcels", null);

        Assert.True(result.IsSuccess);
    }

    // ── Edge Case 8: waybill-authoritative DMS matching ──

    [Fact]
    public async Task Dms_ReusedOrderIdWithDifferentWaybill_IsNotADuplicate()
    {
        using var db = CreateDb();
        var u = NewUser();
        db.Users.Add(u);
        AddDmsTask(db, u, "WB-OLD", 500);
        await db.SaveChangesAsync();

        var svc = new DuplicateDetectionService(db);
        var result = await svc.CheckForDuplicatesAsync("t", null, null, "dms_pre_delivery", "WB-NEW", 500);

        Assert.False(result.Data!.HasDuplicates);
    }

    [Fact]
    public async Task Dms_WaybillLessLegacyRow_StillMatchesByOrderId()
    {
        using var db = CreateDb();
        var u = NewUser();
        db.Users.Add(u);
        var legacy = AddDmsTask(db, u, null, 600);
        await db.SaveChangesAsync();

        var svc = new DuplicateDetectionService(db);

        var withWaybill = await svc.CheckForDuplicatesAsync("t", null, null, "dms_pre_delivery", "WB-NEW", 600);
        Assert.Equal(legacy.Id, Assert.Single(withWaybill.Data!.Matches).TaskId);

        var orderOnly = await svc.CheckForDuplicatesAsync("t", null, null, "dms_pre_delivery", null, 600);
        Assert.Equal(legacy.Id, Assert.Single(orderOnly.Data!.Matches).TaskId);
    }

    // ── helpers ──

    private static TaskService CreateTaskService(AppDbContext db) => new(
        db,
        new Mock<INotificationService>().Object,
        new Mock<IDashboardService>().Object,
        new Mock<IAuditLogService>().Object,
        new Mock<ISlaRiskPredictionService>().Object);

    private static FomsIntegrationController CreateFomsController(AppDbContext db) => new(
        new Mock<IFomsIntegrationService>().Object,
        db,
        Options.Create(new FomsIntegrationSettings()),
        new Mock<Backend.Modules.TaskManagement.IAttachmentService>().Object);
}
