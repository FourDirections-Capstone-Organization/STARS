using System.Net;
using System.Net.Http.Json;
using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Moq;
using Moq.Protected;
using Backend.Controllers;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.DmsIntegration;
using Backend.Modules.Notifications;
using Backend.Modules.TaskManagement;
using Task = System.Threading.Tasks.Task;

namespace Backend.Tests.DmsIntegration;

public class DmsIntegrationTests : IDisposable
{
    private readonly AppDbContext _db;
    private readonly Mock<INotificationService> _mockNotification;
    private readonly Mock<IAuditLogService> _mockAudit;
    private readonly Mock<ILogger<DmsIntegrationService>> _mockLogger;
    private readonly DmsIntegrationSettings _settings;

    public DmsIntegrationTests()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(databaseName: $"STARS_DmsTest_{Guid.NewGuid()}")
            .Options;
        _db = new AppDbContext(options);

        _mockNotification = new Mock<INotificationService>();
        _mockAudit = new Mock<IAuditLogService>();
        _mockLogger = new Mock<ILogger<DmsIntegrationService>>();

        _settings = new DmsIntegrationSettings
        {
            BaseUrl = "https://dms.test.local",
            OutboundApiKey = "test-outbound-key",
            InboundApiKey = "test-inbound-key"
        };
    }

    public void Dispose()
    {
        _db.Database.EnsureDeleted();
        _db.Dispose();
    }

    private DmsIntegrationService CreateService(HttpClient? customClient = null, Microsoft.Extensions.Caching.Memory.IMemoryCache? cache = null)
    {
        var mockHttpFactory = new Mock<IHttpClientFactory>();
        var client = customClient ?? new HttpClient();
        mockHttpFactory.Setup(f => f.CreateClient(DmsIntegrationService.HttpClientName))
            .Returns(client);

        return new DmsIntegrationService(
            _db,
            mockHttpFactory.Object,
            Options.Create(_settings),
            _mockNotification.Object,
            _mockAudit.Object,
            _mockLogger.Object,
            cache);
    }

    [Fact]
    public void ValidateApiKey_ShouldVerifyKeysCorrectly()
    {
        Assert.True(DmsIntegrationService.ValidateApiKey("secret-123", "secret-123"));
        Assert.False(DmsIntegrationService.ValidateApiKey("wrong-key", "secret-123"));
        Assert.False(DmsIntegrationService.ValidateApiKey(null, "secret-123"));
        Assert.False(DmsIntegrationService.ValidateApiKey("secret-123", ""));
    }

    [Fact]
    public async Task UpsertDeliveryDetail_ShouldSaveAndRetrieveDetails()
    {
        var task = new Models.Task
        {
            Id = Guid.NewGuid(),
            Title = "Deliver Critical Documents",
            Description = "Urgent legal contract",
            PriorityLevel = PriorityLevel.High,
            Deadline = DateTime.UtcNow.AddDays(1)
        };
        _db.Tasks.Add(task);
        await _db.SaveChangesAsync();

        var service = CreateService();
        var dto = new UpsertTaskDeliveryDetailDTO
        {
            RecipientName = "Maria Santos",
            RecipientContact = "09171234567",
            DeliveryAddress = "Building A, Ayala Ave, Makati City",
            Area = "Makati",
            PackageDescription = "Sealed Envelope",
            CourierEmployeeId = "DRV-001"
        };

        var result = await service.UpsertDeliveryDetailAsync(task.Id, dto, Guid.NewGuid());

        Assert.True(result.IsSuccess);
        Assert.Equal("Maria Santos", result.Data!.RecipientName);
        Assert.Equal("Makati", result.Data.Area);
        Assert.Equal("Pending", result.Data.SyncStatus);

        var getResult = await service.GetDeliveryDetailAsync(task.Id);
        Assert.True(getResult.IsSuccess);
        Assert.Equal("Building A, Ayala Ave, Makati City", getResult.Data!.DeliveryAddress);
    }

    [Fact]
    public async Task ProcessStatusUpdate_ShouldUpdateDeliveryFieldsAndNotify()
    {
        var taskId = Guid.NewGuid();
        var task = new Models.Task
        {
            Id = taskId,
            Title = "Deliver Contract",
            Description = "Legal package",
            CreatedById = Guid.NewGuid()
        };
        _db.Tasks.Add(task);

        var detail = new TaskDeliveryDetail
        {
            TaskId = taskId,
            RecipientName = "Juan Dela Cruz",
            RecipientContact = "09123456789",
            DeliveryAddress = "Manila",
            DmsWaybillNo = "WB-2026-000001",
            SyncStatus = "Synced"
        };
        _db.TaskDeliveryDetails.Add(detail);
        await _db.SaveChangesAsync();

        var service = CreateService();
        var updateDto = new DmsStatusWebhookDTO
        {
            WaybillNo = "WB-2026-000001",
            StarsTaskId = taskId,
            Status = "In Transit",
            DmsStatus = "Out for Delivery",
            Timestamp = DateTime.UtcNow,
            DriverId = "DRV-001",
            Latitude = 14.5995,
            Longitude = 120.9842
        };

        var result = await service.ProcessStatusUpdateAsync(updateDto);

        Assert.True(result.IsSuccess);
        var updatedDetail = await _db.TaskDeliveryDetails.FirstAsync(d => d.TaskId == taskId);
        Assert.Equal("Out for Delivery", updatedDetail.DmsStatus);
        Assert.Equal("Out for Delivery", updatedDetail.DmsRawStatus);
        Assert.Equal(14.5995, updatedDetail.DmsLatitude);

        _mockNotification.Verify(n => n.SendBulkNotificationAsync(
            It.IsAny<List<Guid>>(),
            NotificationType.TaskUpdated,
            It.Is<string>(s => s.Contains("Out for Delivery")),
            It.Is<string>(s => s.Contains("WB-2026-000001")),
            taskId), Times.Once);
    }

    [Fact]
    public async Task ProcessStatusUpdate_ShouldCompleteTaskAndAssignments_WhenDelivered()
    {
        var taskId = Guid.NewGuid();
        var task = new Models.Task
        {
            Id = taskId,
            Title = "Deliver Urgent Invoice",
            Description = "FOMS Invoice Delivery",
            Status = Backend.Models.Enums.TaskStatus.InProgress,
            CreatedById = Guid.NewGuid(),
            Assignments = new List<TaskAssignment>
            {
                new() { TaskId = taskId, CompletionPercentage = 40 }
            }
        };
        _db.Tasks.Add(task);

        var detail = new TaskDeliveryDetail
        {
            TaskId = taskId,
            RecipientName = "Finance Dept",
            RecipientContact = "09123456789",
            DeliveryAddress = "BGC, Taguig",
            DmsWaybillNo = "WB-2026-000999",
            DmsStatus = "In Transit",
            SyncStatus = "Synced"
        };
        _db.TaskDeliveryDetails.Add(detail);
        await _db.SaveChangesAsync();

        var service = CreateService();
        var updateDto = new DmsStatusWebhookDTO
        {
            WaybillNo = "WB-2026-000999",
            StarsTaskId = taskId,
            Status = "Delivered",
            DmsStatus = "Delivered",
            Timestamp = DateTime.UtcNow
        };

        var result = await service.ProcessStatusUpdateAsync(updateDto);

        Assert.True(result.IsSuccess);
        var updatedTask = await _db.Tasks.Include(t => t.Assignments).FirstAsync(t => t.Id == taskId);
        Assert.Equal(Backend.Models.Enums.TaskStatus.Completed, updatedTask.Status);
        Assert.True(updatedTask.IsApproved);
        Assert.Equal(100, updatedTask.Assignments.First().CompletionPercentage);

        var updatedDetail = await _db.TaskDeliveryDetails.FirstAsync(d => d.TaskId == taskId);
        Assert.Equal("Delivered", updatedDetail.DmsStatus);
    }

    [Fact]
    public async Task ProcessPerformanceBatch_ShouldStoreAndAggregateMetrics()
    {
        var service = CreateService();
        var batch = new DmsPerformanceBatchDTO
        {
            Records = new List<DmsPerformanceRecordDTO>
            {
                new()
                {
                    WaybillNo = "WB-2026-000101",
                    DriverId = "DRV-001",
                    CompletedAt = DateTime.UtcNow.AddHours(-2),
                    SlaTargetAt = DateTime.UtcNow.AddHours(-1),
                    IsOnTime = true
                },
                new()
                {
                    WaybillNo = "WB-2026-000102",
                    DriverId = "DRV-001",
                    CompletedAt = DateTime.UtcNow.AddHours(-1),
                    SlaTargetAt = DateTime.UtcNow.AddHours(-3),
                    IsOnTime = false
                },
                new()
                {
                    WaybillNo = "WB-2026-000103",
                    DriverId = "DRV-002",
                    CompletedAt = DateTime.UtcNow.AddHours(-2),
                    SlaTargetAt = DateTime.UtcNow,
                    IsOnTime = true
                }
            }
        };

        var batchResult = await service.ProcessPerformanceBatchAsync(batch);
        Assert.True(batchResult.IsSuccess);
        Assert.Equal(3, batchResult.Data);

        var summaryAll = await service.GetPerformanceSummaryAsync();
        Assert.True(summaryAll.IsSuccess);
        Assert.Equal(3, summaryAll.Data!.TotalDeliveries);
        Assert.Equal(2, summaryAll.Data.OnTimeCount);
        Assert.Equal(1, summaryAll.Data.LateCount);
        Assert.Equal(66.67, summaryAll.Data.OnTimePercentage);

        var summaryDriver1 = await service.GetPerformanceSummaryAsync("DRV-001");
        Assert.True(summaryDriver1.IsSuccess);
        Assert.Equal(2, summaryDriver1.Data!.TotalDeliveries);
        Assert.Equal(1, summaryDriver1.Data.OnTimeCount);
        Assert.Equal(50.0, summaryDriver1.Data.OnTimePercentage);
    }

    [Fact]
    public async Task CreateDeliveryOrderForTask_WhenDmsReturnsSuccess_ShouldSaveWaybill()
    {
        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "COORD-001",
            FirstName = "Coordinator",
            LastName = "User",
            Email = "coord@example.com",
            PasswordHash = "hash"
        };
        _db.Users.Add(user);

        var taskId = Guid.NewGuid();
        var task = new Models.Task
        {
            Id = taskId,
            Title = "Ship Express Parts",
            Description = "Machine parts",
            PriorityLevel = PriorityLevel.Urgent,
            Deadline = DateTime.UtcNow.AddDays(1),
            CreatedById = user.Id,
            CreatedBy = user
        };
        _db.Tasks.Add(task);

        var detail = new TaskDeliveryDetail
        {
            TaskId = taskId,
            RecipientName = "ACME Industries",
            RecipientContact = "09201234567",
            DeliveryAddress = "Taguig City",
            Area = "Taguig",
            PackageDescription = "Spare Gears",
            CourierEmployeeId = "DRV-002"
        };
        _db.TaskDeliveryDetails.Add(detail);
        await _db.SaveChangesAsync();

        // Mock HTTP response from DMS
        var mockHandler = new Mock<HttpMessageHandler>();
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.IsAny<HttpRequestMessage>(),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(new HttpResponseMessage
            {
                StatusCode = HttpStatusCode.Created,
                Content = JsonContent.Create(new
                {
                    waybillNo = "WB-2026-000789",
                    orderId = 42,
                    status = "Pending",
                    starsTaskId = taskId,
                    alreadyExisted = false
                })
            });

        var client = new HttpClient(mockHandler.Object);
        var service = CreateService(client);

        var result = await service.CreateDeliveryOrderForTaskAsync(taskId, forceApproved: true);

        Assert.True(result.IsSuccess, result.Message);
        Assert.Equal("WB-2026-000789", result.Data!.DmsWaybillNo);
        Assert.Equal(42, result.Data.DmsOrderId);
        Assert.Equal("Synced", result.Data.SyncStatus);

        var saved = await _db.TaskDeliveryDetails.FirstAsync(d => d.TaskId == taskId);
        Assert.Equal("WB-2026-000789", saved.DmsWaybillNo);
        Assert.Equal(42, saved.DmsOrderId);
    }

    [Fact]
    public async Task SyncDeliveryStatus_ShouldQueryDmsAndCompleteTask_WhenDelivered()
    {
        var taskId = Guid.NewGuid();
        var task = new Models.Task
        {
            Id = taskId,
            Title = "Batch Delivery Verification",
            Description = "Operations run",
            Status = Backend.Models.Enums.TaskStatus.InProgress,
            Assignments = new List<TaskAssignment>
            {
                new() { TaskId = taskId, CompletionPercentage = 50 }
            }
        };
        _db.Tasks.Add(task);

        var detail = new TaskDeliveryDetail
        {
            TaskId = taskId,
            RecipientName = "Logistics Hub",
            RecipientContact = "09181112233",
            DeliveryAddress = "Pasig City",
            DmsWaybillNo = "WB-2026-000456",
            DmsOrderId = 101,
            DmsStatus = "In Transit",
            SyncStatus = "Synced"
        };
        _db.TaskDeliveryDetails.Add(detail);
        await _db.SaveChangesAsync();

        var mockHandler = new Mock<HttpMessageHandler>();
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.Is<HttpRequestMessage>(r => r.Method == HttpMethod.Get && r.RequestUri!.ToString().Contains(taskId.ToString())),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(new HttpResponseMessage
            {
                StatusCode = HttpStatusCode.OK,
                Content = JsonContent.Create(new
                {
                    waybillNo = "WB-2026-000456",
                    orderId = 101,
                    status = "Delivered",
                    starsTaskId = taskId
                })
            });

        var client = new HttpClient(mockHandler.Object);
        var service = CreateService(client);

        var syncResult = await service.SyncDeliveryStatusForTaskAsync(taskId);

        Assert.True(syncResult.IsSuccess, syncResult.Message);
        Assert.Equal("Delivered", syncResult.Data!.DmsStatus);

        var updatedTask = await _db.Tasks.Include(t => t.Assignments).FirstAsync(t => t.Id == taskId);
        Assert.Equal(Backend.Models.Enums.TaskStatus.Completed, updatedTask.Status);
        Assert.True(updatedTask.IsApproved);
        Assert.Equal(100, updatedTask.Assignments.First().CompletionPercentage);
    }

    [Fact]
    public async Task GetPerformanceSummary_IncludesDeliveredTaskDeliveryDetails()
    {
        var service = CreateService();
        var taskId = Guid.NewGuid();
        var task = new Backend.Models.Task
        {
            Id = taskId,
            Title = "Parcel Delivery Task",
            Description = "Medical supplies",
            Deadline = DateTime.UtcNow.AddHours(2),
            Status = Backend.Models.Enums.TaskStatus.Completed,
            CreatedAt = DateTime.UtcNow.AddHours(-1)
        };
        var delivery = new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            Task = task,
            RecipientName = "Maria Santos",
            RecipientContact = "09171234567",
            DeliveryAddress = "Makati City",
            DmsWaybillNo = "WB-2026-999888",
            DmsStatus = "Delivered",
            CourierEmployeeId = "DRV-HERO-01",
            CreatedAt = DateTime.UtcNow.AddHours(-1),
            DmsLastSyncedAt = DateTime.UtcNow.AddMinutes(-30)
        };
        _db.Tasks.Add(task);
        _db.TaskDeliveryDetails.Add(delivery);
        await _db.SaveChangesAsync();

        var summary = await service.GetPerformanceSummaryAsync();
        Assert.True(summary.IsSuccess);
        Assert.Contains(summary.Data!.Records, r => r.WaybillNo == "WB-2026-999888");
        var record = summary.Data.Records.First(r => r.WaybillNo == "WB-2026-999888");
        Assert.Equal("DRV-HERO-01", record.DriverId);
        Assert.True(record.IsOnTime);
    }

    [Fact]
    public async Task GetPerformanceSummary_ResolvesDriverNamesFromUsersTable()
    {
        var activeDriver = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "DRV-101",
            FirstName = "Juan",
            LastName = "Dela Cruz",
            Email = "jdelacruz@example.com",
            IsActive = true,
            IsDeactivated = false,
            Username = "jdelacruz",
            PasswordHash = "hash",
            Role = UserRole.Courier
        };
        var inactiveDriver = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "DRV-102",
            FirstName = "Pedro",
            LastName = "Penduko",
            Email = "ppenduko@example.com",
            IsActive = false,
            IsDeactivated = true,
            Username = "ppenduko",
            PasswordHash = "hash",
            Role = UserRole.Courier
        };
        _db.Users.AddRange(activeDriver, inactiveDriver);

        _db.DmsDeliveryPerformances.AddRange(
            new DmsDeliveryPerformance
            {
                WaybillNo = "WB-PERF-01",
                DriverId = "DRV-101",
                CompletedAt = DateTime.UtcNow.AddMinutes(-10),
                SlaTargetAt = DateTime.UtcNow.AddMinutes(30),
                IsOnTime = true,
                ReceivedAt = DateTime.UtcNow
            },
            new DmsDeliveryPerformance
            {
                WaybillNo = "WB-PERF-02",
                DriverId = "DRV-102",
                CompletedAt = DateTime.UtcNow.AddMinutes(-5),
                SlaTargetAt = DateTime.UtcNow.AddMinutes(30),
                IsOnTime = true,
                ReceivedAt = DateTime.UtcNow
            },
            new DmsDeliveryPerformance
            {
                WaybillNo = "WB-PERF-03",
                DriverId = "UNKNOWN-999",
                CompletedAt = DateTime.UtcNow.AddMinutes(-2),
                SlaTargetAt = DateTime.UtcNow.AddMinutes(30),
                IsOnTime = true,
                ReceivedAt = DateTime.UtcNow
            }
        );
        await _db.SaveChangesAsync();

        var service = CreateService();
        var result = await service.GetPerformanceSummaryAsync();

        Assert.True(result.IsSuccess);
        var rec1 = result.Data!.Records.First(r => r.WaybillNo == "WB-PERF-01");
        Assert.Equal("Juan Dela Cruz", rec1.DriverName);
        Assert.True(rec1.DriverIsActive);

        var rec2 = result.Data.Records.First(r => r.WaybillNo == "WB-PERF-02");
        Assert.Equal("Pedro Penduko", rec2.DriverName);
        Assert.False(rec2.DriverIsActive);

        var rec3 = result.Data.Records.First(r => r.WaybillNo == "WB-PERF-03");
        Assert.Equal("UNKNOWN-999", rec3.DriverName);
        Assert.Null(rec3.DriverIsActive);
    }

    [Fact]
    public async Task GetDeliveryDetail_ResolvesCourierFullNameAndPodMetadata()
    {
        var driver = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "DRV-COUR-01",
            FirstName = "Maria",
            LastName = "Clara",
            IsActive = true,
            IsDeactivated = false,
            Username = "mclara",
            PasswordHash = "hash",
            Role = UserRole.Courier,
            Email = "mclara@example.com"
        };
        _db.Users.Add(driver);

        var taskId = Guid.NewGuid();
        var task = new Backend.Models.Task
        {
            Id = taskId,
            Title = "Delivery Task with POD",
            Description = "VIP Shipment",
            PriorityLevel = PriorityLevel.High,
            Deadline = DateTime.UtcNow.AddDays(1)
        };
        _db.Tasks.Add(task);

        var detail = new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            RecipientName = "Crisostomo Ibarra",
            RecipientContact = "09181112233",
            DeliveryAddress = "Intramuros, Manila",
            CourierEmployeeId = "DRV-COUR-01",
            DmsWaybillNo = "WB-POD-001",
            DmsStatus = "Delivered"
        };
        _db.TaskDeliveryDetails.Add(detail);

        var podAttachment = new TaskAttachment
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            FileName = "POD_WB-POD-001.jpg",
            FilePath = "https://dms.test.local/uploads/pod-001.jpg",
            FileSize = 1024,
            FileType = ".jpg",
            Description = "Proof of Delivery (POD) from DMS",
            UploadedById = driver.Id,
            CreatedAt = DateTime.UtcNow
        };
        _db.TaskAttachments.Add(podAttachment);
        await _db.SaveChangesAsync();

        var service = CreateService();
        var result = await service.GetDeliveryDetailAsync(taskId);

        Assert.True(result.IsSuccess);
        Assert.Equal("Maria Clara", result.Data!.CourierFullName);
        Assert.True(result.Data.CourierIsActive);
        Assert.Equal("POD_WB-POD-001.jpg", result.Data.PodFileName);
        Assert.Equal($"/api/dms-integration/tasks/{taskId}/pod/download?inline=true", result.Data.PodUrl);
        Assert.Equal("Maria Clara", result.Data.PodUploadedBy);
    }

    [Fact]
    public async Task ProcessStatusUpdate_PersistsPodAttachmentAndUpdatesStatus()
    {
        var taskId = Guid.NewGuid();
        var task = new Backend.Models.Task
        {
            Id = taskId,
            Title = "Status Update Task",
            Description = "Testing POD extraction",
            PriorityLevel = PriorityLevel.Medium,
            Deadline = DateTime.UtcNow.AddDays(1),
            Status = Backend.Models.Enums.TaskStatus.InProgress
        };
        _db.Tasks.Add(task);

        var detail = new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            RecipientName = "Test Recipient",
            RecipientContact = "09990001111",
            DeliveryAddress = "Quezon City",
            DmsWaybillNo = "WB-WEBHOOK-99",
            DmsStatus = "In Transit"
        };
        _db.TaskDeliveryDetails.Add(detail);
        await _db.SaveChangesAsync();

        var service = CreateService();
        var webhook = new DmsStatusWebhookDTO
        {
            WaybillNo = "WB-WEBHOOK-99",
            StarsTaskId = taskId,
            Status = "Delivered",
            DriverId = "DRV-NEW-99",
            PodUrl = "https://dms.test.local/uploads/signed-receipt.png",
            Timestamp = DateTime.UtcNow
        };

        var response = await service.ProcessStatusUpdateAsync(webhook);
        Assert.True(response.IsSuccess);

        var updatedTask = await _db.Tasks.FirstAsync(t => t.Id == taskId);
        Assert.Equal(Backend.Models.Enums.TaskStatus.Completed, updatedTask.Status);

        var updatedDetail = await _db.TaskDeliveryDetails.FirstAsync(d => d.TaskId == taskId);
        Assert.Equal("Delivered", updatedDetail.DmsStatus);
        Assert.Equal("DRV-NEW-99", updatedDetail.CourierEmployeeId);

        var attachment = await _db.TaskAttachments.FirstOrDefaultAsync(a => a.TaskId == taskId);
        Assert.NotNull(attachment);
        Assert.Contains("Proof of Delivery", attachment.Description);
        Assert.Equal("https://dms.test.local/uploads/signed-receipt.png", attachment.FilePath);
        Assert.Equal("signed-receipt.png", attachment.FileName);
    }

    [Fact]
    public async Task GetTaskPod_EnforcesRbacPermissionsCorrectly()
    {
        var managerId = Guid.NewGuid();
        var assignedCourierId = Guid.NewGuid();
        var unassignedCourierId = Guid.NewGuid();

        var managerUser = new User
        {
            Id = managerId,
            EmployeeNumber = "MGR-001",
            FirstName = "Manager",
            LastName = "User",
            Email = "mgr@example.com",
            Role = UserRole.Manager
        };
        var assignedCourierUser = new User
        {
            Id = assignedCourierId,
            EmployeeNumber = "DRV-ASSIGNED",
            FirstName = "Assigned",
            LastName = "Courier",
            Email = "assigned@example.com",
            Role = UserRole.Courier
        };
        var unassignedCourierUser = new User
        {
            Id = unassignedCourierId,
            EmployeeNumber = "DRV-UNASSIGNED",
            FirstName = "Unassigned",
            LastName = "Courier",
            Email = "unassigned@example.com",
            Role = UserRole.Courier
        };
        _db.Users.AddRange(managerUser, assignedCourierUser, unassignedCourierUser);

        var taskId = Guid.NewGuid();
        var task = new Backend.Models.Task
        {
            Id = taskId,
            Title = "RBAC POD Task",
            Description = "Confidential customer details",
            PriorityLevel = PriorityLevel.High,
            Deadline = DateTime.UtcNow.AddDays(1),
            IsConfidential = false,
            Assignments = new List<TaskAssignment>
            {
                new() { TaskId = taskId, AssignedUserId = assignedCourierId }
            }
        };
        _db.Tasks.Add(task);

        var podAttachment = new TaskAttachment
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            FileName = "POD_Proof.jpg",
            FilePath = "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
            Description = "Proof of Delivery (POD) from DMS",
            UploadedById = assignedCourierId,
            CreatedAt = DateTime.UtcNow
        };
        _db.TaskAttachments.Add(podAttachment);
        await _db.SaveChangesAsync();

        var service = CreateService();

        // 1. Manager has access
        var mgrResult = await service.GetTaskPodAsync(taskId, managerId, UserRole.Manager);
        Assert.True(mgrResult.IsSuccess);
        Assert.True(mgrResult.Data!.HasPod);
        Assert.Equal("POD_Proof.jpg", mgrResult.Data.FileName);

        // 2. Assigned Courier has access
        var assignedResult = await service.GetTaskPodAsync(taskId, assignedCourierId, UserRole.Courier);
        Assert.True(assignedResult.IsSuccess);
        Assert.True(assignedResult.Data!.HasPod);

        // 3. Unassigned Courier is Denied (403)
        var unassignedResult = await service.GetTaskPodAsync(taskId, unassignedCourierId, UserRole.Courier);
        Assert.False(unassignedResult.IsSuccess);
        Assert.Contains("Access denied", unassignedResult.Message);

        // 4. Confidential task: Courier is denied even if assigned
        task.IsConfidential = true;
        await _db.SaveChangesAsync();

        var confResult = await service.GetTaskPodAsync(taskId, assignedCourierId, UserRole.Courier);
        Assert.False(confResult.IsSuccess);
        Assert.Contains("Access denied: task is confidential", confResult.Message);

        // Manager still has access to confidential tasks
        var mgrConfResult = await service.GetTaskPodAsync(taskId, managerId, UserRole.Manager);
        Assert.True(mgrConfResult.IsSuccess);
    }

    [Fact]
    public async Task DownloadTaskPod_ReturnsBytesForBase64AndEnforcesRbac()
    {
        var managerId = Guid.NewGuid();
        var unauthorizedUserId = Guid.NewGuid();

        var managerUser = new User
        {
            Id = managerId,
            EmployeeNumber = "MGR-002",
            FirstName = "Manager",
            LastName = "Download",
            Email = "mgrdown@example.com",
            Role = UserRole.Manager
        };
        var unauthorizedUser = new User
        {
            Id = unauthorizedUserId,
            EmployeeNumber = "DSP-001",
            FirstName = "Dispatcher",
            LastName = "User",
            Email = "dsp@example.com",
            Role = UserRole.Dispatcher
        };
        _db.Users.AddRange(managerUser, unauthorizedUser);

        var taskId = Guid.NewGuid();
        var dummyBytes = new byte[] { 0x01, 0x02, 0x03, 0x04 };
        var base64Str = $"data:image/png;base64,{Convert.ToBase64String(dummyBytes)}";

        var task = new Backend.Models.Task
        {
            Id = taskId,
            Title = "Download POD Task",
            Description = "Test download",
            PriorityLevel = PriorityLevel.Medium,
            Deadline = DateTime.UtcNow.AddDays(1)
        };
        _db.Tasks.Add(task);

        var pod = new TaskAttachment
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            FileName = "delivery_receipt.png",
            FilePath = base64Str,
            Description = "Proof of Delivery (POD) from DMS",
            UploadedById = managerId,
            CreatedAt = DateTime.UtcNow
        };
        _db.TaskAttachments.Add(pod);
        await _db.SaveChangesAsync();

        var service = CreateService();

        // Unauthorized user (unassigned dispatcher)
        var unauthResult = await service.DownloadTaskPodAsync(taskId, unauthorizedUserId, UserRole.Dispatcher);
        Assert.Null(unauthResult);

        // Authorized Manager
        var authResult = await service.DownloadTaskPodAsync(taskId, managerId, UserRole.Manager);
        Assert.NotNull(authResult);
        Assert.Equal("delivery_receipt.png", authResult.Value.FileName);
        Assert.Equal("image/png", authResult.Value.ContentType);
        Assert.Equal(dummyBytes, authResult.Value.FileBytes);
    }

    [Fact]
    public async Task GetPendingOrders_NormalizesDateOnlyDeadlinesAndResolvesDriverName()
    {
        var driver = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "DRV-008",
            FirstName = "Ricardo",
            LastName = "Bautista",
            IsActive = true,
            IsDeactivated = false,
            Username = "rbautista",
            PasswordHash = "hash",
            Role = UserRole.Courier,
            Email = "rbautista@example.com"
        };
        _db.Users.Add(driver);
        await _db.SaveChangesAsync();

        var pendingOrdersJson = @"[
            {
                ""orderId"": 101,
                ""waybillNo"": ""WB-PENDING-001"",
                ""clientName"": ""Apex Logistics"",
                ""recipientName"": ""Juan Perez"",
                ""recipientContact"": ""09171234567"",
                ""recipientAddress"": ""123 Main St"",
                ""area"": ""Makati"",
                ""packageDescription"": ""Documents"",
                ""orderDate"": ""2026-11-10T02:00:00Z"",
                ""expectedDelivery"": ""2026-11-13T08:30:00Z"",
                ""driverEmployeeId"": ""DRV-008"",
                ""status"": ""Pending""
            },
            {
                ""orderId"": 102,
                ""waybillNo"": ""WB-PENDING-002"",
                ""clientName"": ""Global Supplies"",
                ""recipientName"": ""Maria Reyes"",
                ""recipientContact"": ""09187654321"",
                ""recipientAddress"": ""456 High St"",
                ""area"": ""Taguig"",
                ""packageDescription"": ""Hardware"",
                ""orderDate"": ""2026-11-10T03:00:00Z"",
                ""expectedDelivery"": ""2026-11-14T00:00:00"",
                ""driverId"": ""EMP-UNMAPPED"",
                ""status"": ""Pending""
            },
            {
                ""orderId"": 103,
                ""waybillNo"": ""WB-PENDING-003"",
                ""clientName"": ""Zenith Corp"",
                ""recipientName"": ""Carlos Tan"",
                ""recipientContact"": ""09191112222"",
                ""recipientAddress"": ""789 Bay St"",
                ""area"": ""Pasay"",
                ""packageDescription"": ""Electronics"",
                ""orderDate"": ""2026-11-10T04:00:00Z"",
                ""expectedDelivery"": ""2026-11-15T14:15:00Z"",
                ""status"": ""Pending""
            }
        ]";

        var mockHandler = new Mock<HttpMessageHandler>();
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.Is<HttpRequestMessage>(req => req.RequestUri!.ToString().Contains("/api/integration/stars/pending-orders")),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(new HttpResponseMessage
            {
                StatusCode = HttpStatusCode.OK,
                Content = new StringContent(pendingOrdersJson, System.Text.Encoding.UTF8, "application/json")
            });

        var client = new HttpClient(mockHandler.Object);
        var service = CreateService(client);

        var result = await service.GetPendingOrdersAsync();

        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data);
        Assert.Equal(3, result.Data.Count);

        // Order 101: mapped driver DRV-008 -> Ricardo Bautista
        var order101 = result.Data.First(o => o.OrderId == 101);
        Assert.Equal("DRV-008", order101.DriverEmployeeId);
        Assert.Equal("DRV-008", order101.DriverId);
        Assert.Equal("Ricardo Bautista", order101.DriverName);
        Assert.Equal("Ricardo Bautista", order101.CourierFullName);
        Assert.True(order101.DriverIsActive);
        Assert.Equal("2026-11-13", order101.ExpectedDeliveryDate);
        Assert.Equal(new DateTime(2026, 11, 13, 0, 0, 0, DateTimeKind.Utc), order101.ExpectedDelivery);

        // Order 102: unmapped driver EMP-UNMAPPED -> fallback to ID
        var order102 = result.Data.First(o => o.OrderId == 102);
        Assert.Equal("EMP-UNMAPPED", order102.DriverEmployeeId);
        Assert.Equal("EMP-UNMAPPED", order102.DriverId);
        Assert.Equal("EMP-UNMAPPED", order102.DriverName);
        Assert.Null(order102.DriverIsActive);
        Assert.Equal("2026-11-14", order102.ExpectedDeliveryDate);
        Assert.Equal(new DateTime(2026, 11, 14, 0, 0, 0, DateTimeKind.Utc), order102.ExpectedDelivery);

        // Order 103: unassigned driver
        var order103 = result.Data.First(o => o.OrderId == 103);
        Assert.Null(order103.DriverEmployeeId);
        Assert.Null(order103.DriverId);
        Assert.Equal("Unassigned", order103.DriverName);
        Assert.Equal("2026-11-15", order103.ExpectedDeliveryDate);
        Assert.Equal(new DateTime(2026, 11, 15, 0, 0, 0, DateTimeKind.Utc), order103.ExpectedDelivery);
    }

    [Fact]
    public async Task CreateDeliveryOrderForTask_PayloadIncludesDateOnlyDeadlineAndDriverKeys()
    {
        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "COORD-002",
            FirstName = "Coordinator",
            LastName = "User",
            Email = "coord2@example.com",
            PasswordHash = "hash"
        };
        var driver = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "DRV-008",
            FirstName = "Ricardo",
            LastName = "Bautista",
            Email = "rbautista2@example.com",
            PasswordHash = "hash"
        };
        _db.Users.AddRange(user, driver);

        var taskId = Guid.NewGuid();
        var task = new Models.Task
        {
            Id = taskId,
            Title = "Ship Spare Parts",
            Description = "Machine parts",
            PriorityLevel = PriorityLevel.High,
            Deadline = new DateTime(2026, 11, 20, 15, 45, 0, DateTimeKind.Utc),
            CreatedById = user.Id,
            CreatedBy = user
        };
        _db.Tasks.Add(task);

        var detail = new TaskDeliveryDetail
        {
            TaskId = taskId,
            RecipientName = "Beta Logistics",
            RecipientContact = "09201234567",
            DeliveryAddress = "Taguig City",
            Area = "Taguig",
            PackageDescription = "Spare Gears",
            CourierEmployeeId = "DRV-008"
        };
        _db.TaskDeliveryDetails.Add(detail);
        await _db.SaveChangesAsync();

        string capturedPayload = string.Empty;
        var mockHandler = new Mock<HttpMessageHandler>();
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.Is<HttpRequestMessage>(req => req.Method == HttpMethod.Post && req.RequestUri!.ToString().Contains("/api/integration/stars/delivery-orders")),
                ItExpr.IsAny<CancellationToken>())
            .Callback<HttpRequestMessage, CancellationToken>((req, _) =>
            {
                capturedPayload = req.Content!.ReadAsStringAsync().GetAwaiter().GetResult();
            })
            .ReturnsAsync(new HttpResponseMessage
            {
                StatusCode = HttpStatusCode.Created,
                Content = JsonContent.Create(new
                {
                    waybillNo = "WB-2026-999999",
                    orderId = 999,
                    status = "Pending",
                    starsTaskId = taskId,
                    alreadyExisted = false
                })
            });

        var client = new HttpClient(mockHandler.Object);
        var service = CreateService(client);

        var result = await service.CreateDeliveryOrderForTaskAsync(taskId, forceApproved: true);

        Assert.True(result.IsSuccess);
        Assert.NotEmpty(capturedPayload);

        using var doc = System.Text.Json.JsonDocument.Parse(capturedPayload);
        var root = doc.RootElement;

        Assert.Equal("2026-11-20", root.GetProperty("expectedDelivery").GetString());
        Assert.Equal("2026-11-20", root.GetProperty("expectedDeliveryDate").GetString());
        Assert.Equal("2026-11-20", root.GetProperty("deadline").GetString());
        Assert.Equal("DRV-008", root.GetProperty("courierEmployeeId").GetString());
        Assert.Equal("DRV-008", root.GetProperty("driverEmployeeId").GetString());
        Assert.Equal("DRV-008", root.GetProperty("driverId").GetString());
        Assert.Equal("Ricardo Bautista", root.GetProperty("driverName").GetString());
    }

    [Fact]
    public async Task GetDeliveryDetail_IncludesDateOnlyDeadlineAndDriverAliases()
    {
        var driver = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "DRV-008",
            FirstName = "Ricardo",
            LastName = "Bautista",
            IsActive = true,
            IsDeactivated = false,
            Username = "rbautista3",
            PasswordHash = "hash",
            Role = UserRole.Courier,
            Email = "rbautista3@example.com"
        };
        _db.Users.Add(driver);

        var taskId = Guid.NewGuid();
        var task = new Models.Task
        {
            Id = taskId,
            Title = "Deliver Sensitive File",
            Description = "Confidential",
            PriorityLevel = PriorityLevel.Medium,
            Deadline = new DateTime(2026, 11, 25, 17, 0, 0, DateTimeKind.Utc)
        };
        _db.Tasks.Add(task);

        var detail = new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            RecipientName = "Gamma Corp",
            RecipientContact = "09120001111",
            DeliveryAddress = "Makati Ave",
            CourierEmployeeId = "DRV-008",
            DmsWaybillNo = "WB-DATE-001"
        };
        _db.TaskDeliveryDetails.Add(detail);
        await _db.SaveChangesAsync();

        var service = CreateService();
        var result = await service.GetDeliveryDetailAsync(taskId);

        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data);
        Assert.Equal("2026-11-25", result.Data.ExpectedDeliveryDate);
        Assert.Equal("DRV-008", result.Data.CourierEmployeeId);
        Assert.Equal("DRV-008", result.Data.DriverId);
        Assert.Equal("DRV-008", result.Data.DriverEmployeeId);
        Assert.Equal("Ricardo Bautista", result.Data.CourierFullName);
        Assert.Equal("Ricardo Bautista", result.Data.DriverName);
        Assert.True(result.Data.DriverIsActive);
    }

    [Fact]
    public async Task SyncDeliveryStatus_ParsesDriverEmployeeIdOrDriverId()
    {
        var taskId = Guid.NewGuid();
        var task = new Models.Task
        {
            Id = taskId,
            Title = "Ongoing Delivery",
            Description = "Package in transit",
            PriorityLevel = PriorityLevel.Medium,
            Deadline = DateTime.UtcNow.AddDays(1)
        };
        _db.Tasks.Add(task);

        var detail = new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            RecipientName = "Recipient A",
            RecipientContact = "09170002222",
            DeliveryAddress = "Pasig",
            DmsWaybillNo = "WB-SYNC-DRIVER-01",
            DmsStatus = "Pending"
        };
        _db.TaskDeliveryDetails.Add(detail);
        await _db.SaveChangesAsync();

        var mockHandler = new Mock<HttpMessageHandler>();
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.Is<HttpRequestMessage>(req => req.Method == HttpMethod.Get && req.RequestUri!.ToString().Contains("/api/integration/stars/delivery-orders/")),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(new HttpResponseMessage
            {
                StatusCode = HttpStatusCode.OK,
                Content = JsonContent.Create(new
                {
                    waybillNo = "WB-SYNC-DRIVER-01",
                    orderId = 555,
                    status = "In Transit",
                    driverEmployeeId = "DRV-008"
                })
            });

        var client = new HttpClient(mockHandler.Object);
        var service = CreateService(client);

        var result = await service.SyncDeliveryStatusForTaskAsync(taskId);

        Assert.True(result.IsSuccess);
        Assert.Equal("DRV-008", result.Data!.CourierEmployeeId);
        Assert.Equal("DRV-008", result.Data.DriverId);

        var savedDetail = await _db.TaskDeliveryDetails.FirstAsync(d => d.TaskId == taskId);
        Assert.Equal("DRV-008", savedDetail.CourierEmployeeId);
    }

    [Fact]
    public async Task QaDefectScenarios_VerifyDmsSync_MidnightDeadlineNormalization_And_DriverIdKeyResolution()
    {
        // Scenario 1: Midnight deadline normalization
        // DMS passes ExpectedDelivery at UTC midnight (00:00:00Z) or date-only string.
        // STARS backend normalizes it to date-only string YYYY-MM-DD and UTC midnight DateTime without offset shifts.
        var driver = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "EMP-008",
            FirstName = "Ricardo",
            LastName = "Bautista",
            Role = UserRole.Courier,
            Username = "rbautista_qa",
            Email = "rbautista_qa@example.com"
        };
        _db.Users.Add(driver);
        await _db.SaveChangesAsync();

        var pendingOrdersJson = @"[
            {
                ""orderId"": 801,
                ""waybillNo"": ""WB-QA-001"",
                ""clientName"": ""QA Logistics"",
                ""recipientName"": ""Juan Dela Cruz"",
                ""recipientContact"": ""09170009999"",
                ""recipientAddress"": ""100 Ayala Ave, Makati"",
                ""area"": ""Makati"",
                ""packageDescription"": ""Sensitive Legal Docs"",
                ""orderDate"": ""2026-11-10T01:00:00Z"",
                ""expectedDelivery"": ""2026-11-25T00:00:00Z"",
                ""driverEmployeeId"": ""EMP-008"",
                ""status"": ""Pending""
            }
        ]";

        var mockHandler = new Mock<HttpMessageHandler>();
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.Is<HttpRequestMessage>(req => req.RequestUri!.ToString().Contains("/api/integration/stars/pending-orders")),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(new HttpResponseMessage
            {
                StatusCode = HttpStatusCode.OK,
                Content = new StringContent(pendingOrdersJson, System.Text.Encoding.UTF8, "application/json")
            });

        var client = new HttpClient(mockHandler.Object);
        var service = CreateService(client);

        var result = await service.GetPendingOrdersAsync();

        Assert.True(result.IsSuccess);
        var order = Assert.Single(result.Data);

        // Verification of Scenario 1 (Date-only normalization, no timezone shift)
        Assert.Equal("2026-11-25", order.ExpectedDeliveryDate);
        Assert.Equal(new DateTime(2026, 11, 25, 0, 0, 0, DateTimeKind.Utc), order.ExpectedDelivery);

        // Verification of Scenario 2 (Driver ID as key and paired name resolution)
        Assert.Equal("EMP-008", order.DriverEmployeeId);
        Assert.Equal("EMP-008", order.DriverId);
        Assert.Equal("Ricardo Bautista", order.DriverName);
        Assert.Equal("Ricardo Bautista", order.CourierFullName);
    }

    [Fact]
    public async Task UpsertDeliveryDetail_CapturesAndPersistsCourierFullName_AndResolvesFromUsers()
    {
        // Scenario A: Persists explicit CourierFullName even if user unmapped in Users table
        var taskA = new Models.Task
        {
            Id = Guid.NewGuid(),
            Title = "Task A",
            Deadline = DateTime.UtcNow.AddDays(1)
        };
        _db.Tasks.Add(taskA);
        await _db.SaveChangesAsync();

        var service = CreateService();
        var dtoA = new UpsertTaskDeliveryDetailDTO
        {
            RecipientName = "Recipient A",
            RecipientContact = "09170001111",
            DeliveryAddress = "Taguig",
            CourierEmployeeId = "UNMAPPED-01",
            CourierFullName = "Explicit Driver Name"
        };

        var resultA = await service.UpsertDeliveryDetailAsync(taskA.Id, dtoA, Guid.NewGuid());
        Assert.True(resultA.IsSuccess);
        Assert.Equal("Explicit Driver Name", resultA.Data!.CourierFullName);
        Assert.Equal("Explicit Driver Name", resultA.Data.DriverName);

        var savedDetailA = await _db.TaskDeliveryDetails.FirstAsync(d => d.TaskId == taskA.Id);
        Assert.Equal("Explicit Driver Name", savedDetailA.CourierFullName);

        // Scenario B: Resolves CourierFullName from Users table when omitted in DTO
        var mappedUser = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "EMP-KNOWN-99",
            FirstName = "Andres",
            LastName = "Bonifacio",
            Role = UserRole.Courier,
            Username = "abonifacio",
            Email = "abonifacio@example.com"
        };
        _db.Users.Add(mappedUser);

        var taskB = new Models.Task
        {
            Id = Guid.NewGuid(),
            Title = "Task B",
            Deadline = DateTime.UtcNow.AddDays(1)
        };
        _db.Tasks.Add(taskB);
        await _db.SaveChangesAsync();

        var dtoB = new UpsertTaskDeliveryDetailDTO
        {
            RecipientName = "Recipient B",
            RecipientContact = "09170002222",
            DeliveryAddress = "Caloocan",
            CourierEmployeeId = "EMP-KNOWN-99"
        };

        var resultB = await service.UpsertDeliveryDetailAsync(taskB.Id, dtoB, Guid.NewGuid());
        Assert.True(resultB.IsSuccess);
        Assert.Equal("Andres Bonifacio", resultB.Data!.CourierFullName);

        var savedDetailB = await _db.TaskDeliveryDetails.FirstAsync(d => d.TaskId == taskB.Id);
        Assert.Equal("Andres Bonifacio", savedDetailB.CourierFullName);
    }

    [Fact]
    public async Task SyncDeliveryStatus_CapturesAndPersistsDriverNameFromDmsPayload_EvenWhenUnmappedInUsers()
    {
        var taskId = Guid.NewGuid();
        var task = new Models.Task
        {
            Id = taskId,
            Title = "DMS Status Sync Courier Name",
            Deadline = DateTime.UtcNow.AddDays(1)
        };
        _db.Tasks.Add(task);

        var detail = new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            RecipientName = "Recipient C",
            RecipientContact = "09170003333",
            DeliveryAddress = "Quezon City",
            DmsWaybillNo = "WB-SYNC-COURIER-NAME-01",
            DmsStatus = "Pending"
        };
        _db.TaskDeliveryDetails.Add(detail);
        await _db.SaveChangesAsync();

        var mockHandler = new Mock<HttpMessageHandler>();
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.Is<HttpRequestMessage>(req => req.Method == HttpMethod.Get && req.RequestUri!.ToString().Contains("/api/integration/stars/delivery-orders/")),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(new HttpResponseMessage
            {
                StatusCode = HttpStatusCode.OK,
                Content = JsonContent.Create(new
                {
                    waybillNo = "WB-SYNC-COURIER-NAME-01",
                    orderId = 777,
                    status = "In Transit",
                    driverEmployeeId = "EMP-UNMAPPED-55",
                    driverName = "Ricardo Bautista"
                })
            });

        var client = new HttpClient(mockHandler.Object);
        var service = CreateService(client);

        var result = await service.SyncDeliveryStatusForTaskAsync(taskId);

        Assert.True(result.IsSuccess);
        Assert.Equal("EMP-UNMAPPED-55", result.Data!.CourierEmployeeId);
        Assert.Equal("Ricardo Bautista", result.Data.CourierFullName);
        Assert.Equal("Ricardo Bautista", result.Data.DriverName);

        var savedDetail = await _db.TaskDeliveryDetails.FirstAsync(d => d.TaskId == taskId);
        Assert.Equal("EMP-UNMAPPED-55", savedDetail.CourierEmployeeId);
        Assert.Equal("Ricardo Bautista", savedDetail.CourierFullName);
    }

    [Fact]
    public async Task ProcessStatusUpdate_CapturesAndPersistsDriverNameFromWebhook()
    {
        var taskId = Guid.NewGuid();
        var task = new Models.Task
        {
            Id = taskId,
            Title = "Webhook Driver Name Task",
            CreatedById = Guid.NewGuid()
        };
        _db.Tasks.Add(task);

        var detail = new TaskDeliveryDetail
        {
            TaskId = taskId,
            RecipientName = "Webhook Recipient",
            RecipientContact = "09123456789",
            DeliveryAddress = "Mandaluyong",
            DmsWaybillNo = "WB-WEBHOOK-DRIVER-01",
            SyncStatus = "Synced"
        };
        _db.TaskDeliveryDetails.Add(detail);
        await _db.SaveChangesAsync();

        var service = CreateService();
        var updateDto = new DmsStatusWebhookDTO
        {
            WaybillNo = "WB-WEBHOOK-DRIVER-01",
            StarsTaskId = taskId,
            Status = "In Transit",
            DriverId = "EMP-UNMAPPED-88",
            DriverName = "Emilio Aguinaldo",
            Timestamp = DateTime.UtcNow
        };

        var result = await service.ProcessStatusUpdateAsync(updateDto);
        Assert.True(result.IsSuccess);

        var savedDetail = await _db.TaskDeliveryDetails.FirstAsync(d => d.TaskId == taskId);
        Assert.Equal("EMP-UNMAPPED-88", savedDetail.CourierEmployeeId);
        Assert.Equal("Emilio Aguinaldo", savedDetail.CourierFullName);
    }

    [Fact]
    public async Task GetPendingOrders_PreservesDmsDriverNameWhenUnmappedInUsers_AndFallsBackToIdWhenEmpty()
    {
        var pendingOrdersJson = @"[
            {
                ""orderId"": 901,
                ""waybillNo"": ""WB-PRESERVE-01"",
                ""clientName"": ""Preserve Logistics"",
                ""recipientName"": ""Juan Recipient"",
                ""recipientContact"": ""09170001234"",
                ""recipientAddress"": ""Makati"",
                ""area"": ""Makati"",
                ""orderDate"": ""2026-11-10T00:00:00Z"",
                ""expectedDelivery"": ""2026-11-20T00:00:00Z"",
                ""driverEmployeeId"": ""EMP-UNMAPPED-100"",
                ""driverName"": ""Ricardo Bautista"",
                ""status"": ""Pending""
            },
            {
                ""orderId"": 902,
                ""waybillNo"": ""WB-FALLBACK-02"",
                ""clientName"": ""Fallback Logistics"",
                ""recipientName"": ""Pedro Recipient"",
                ""recipientContact"": ""09170005678"",
                ""recipientAddress"": ""Pasay"",
                ""area"": ""Pasay"",
                ""orderDate"": ""2026-11-10T00:00:00Z"",
                ""expectedDelivery"": ""2026-11-20T00:00:00Z"",
                ""driverEmployeeId"": ""EMP-UNMAPPED-200"",
                ""driverName"": null,
                ""status"": ""Pending""
            }
        ]";

        var mockHandler = new Mock<HttpMessageHandler>();
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.Is<HttpRequestMessage>(req => req.RequestUri!.ToString().Contains("/api/integration/stars/pending-orders")),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(new HttpResponseMessage
            {
                StatusCode = HttpStatusCode.OK,
                Content = new StringContent(pendingOrdersJson, System.Text.Encoding.UTF8, "application/json")
            });

        var client = new HttpClient(mockHandler.Object);
        var service = CreateService(client);

        var result = await service.GetPendingOrdersAsync();

        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data);
        Assert.Equal(2, result.Data.Count);

        var order1 = result.Data.First(o => o.OrderId == 901);
        Assert.Equal("EMP-UNMAPPED-100", order1.DriverEmployeeId);
        Assert.Equal("Ricardo Bautista", order1.DriverName);

        var order2 = result.Data.First(o => o.OrderId == 902);
        Assert.Equal("EMP-UNMAPPED-200", order2.DriverEmployeeId);
        Assert.Equal("EMP-UNMAPPED-200", order2.DriverName);
    }

    [Fact]
    public async Task GetAllDeliveries_ReturnsPersistedCourierFullName_WhenDriverUnmappedInUsers()
    {
        var taskId = Guid.NewGuid();
        var task = new Models.Task
        {
            Id = taskId,
            Title = "Task with Persisted Courier Name",
            TaskNumber = "TSK-PERSIST-01"
        };
        _db.Tasks.Add(task);

        var detail = new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            RecipientName = "Recipient X",
            RecipientContact = "09170009999",
            DeliveryAddress = "Taguig",
            CourierEmployeeId = "EMP-UNMAPPED-777",
            CourierFullName = "Apolinario Mabini",
            DmsWaybillNo = "WB-PERSIST-01",
            DmsStatus = "Delivered"
        };
        _db.TaskDeliveryDetails.Add(detail);
        await _db.SaveChangesAsync();

        var service = CreateService();
        var result = await service.GetAllDeliveriesAsync();

        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data);

        var item = Assert.Single(result.Data, d => d.TaskId == taskId);
        Assert.Equal("EMP-UNMAPPED-777", item.CourierEmployeeId);
        Assert.Equal("Apolinario Mabini", item.CourierFullName);
        Assert.Equal("Apolinario Mabini", item.DriverName);
    }

    [Fact]
    public async Task GetAllDeliveries_AugmentsWithPendingOrders_WhenTaskDeliveryDetailsIsEmpty()
    {
        var pendingOrdersJson = @"[
            {
                ""orderId"": 901,
                ""waybillNo"": ""WB-DMS-AUTO-01"",
                ""clientName"": ""Apex Deliveries"",
                ""recipientName"": ""Elena Roxas"",
                ""recipientContact"": ""09170001234"",
                ""recipientAddress"": ""BGC Taguig"",
                ""area"": ""Taguig"",
                ""packageDescription"": ""Corporate Legal Dossier"",
                ""orderDate"": ""2026-11-11T09:00:00Z"",
                ""expectedDelivery"": ""2026-11-12T15:00:00Z"",
                ""driverEmployeeId"": ""EMP-008"",
                ""driverName"": ""Ricardo Bautista"",
                ""status"": ""Pending""
            }
        ]";

        var mockHandler = new Mock<HttpMessageHandler>();
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.Is<HttpRequestMessage>(req => req.RequestUri!.ToString().Contains("/api/integration/stars/pending-orders")),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(new HttpResponseMessage
            {
                StatusCode = HttpStatusCode.OK,
                Content = new StringContent(pendingOrdersJson, System.Text.Encoding.UTF8, "application/json")
            });

        var client = new HttpClient(mockHandler.Object);
        var service = CreateService(client);

        var result = await service.GetAllDeliveriesAsync();

        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data);
        var delivery = Assert.Single(result.Data);
        Assert.Equal("WB-DMS-AUTO-01", delivery.DmsWaybillNo);
        Assert.Equal("Elena Roxas", delivery.RecipientName);
        Assert.Equal("Taguig", delivery.Area);
        Assert.Equal("EMP-008", delivery.CourierEmployeeId);
        Assert.Equal("Ricardo Bautista", delivery.CourierFullName);
        Assert.Equal("Pending", delivery.DmsStatus);
    }

    [Fact]
    public async Task GetAllDeliveries_HandlesDuplicateEmployeeNumbersSafely()
    {
        var taskId = Guid.NewGuid();
        _db.Tasks.Add(new Models.Task
        {
            Id = taskId,
            Title = "Task Duplicate Driver Check",
            TaskNumber = "TSK-DUP-01"
        });

        _db.Users.AddRange(
            new User
            {
                Id = Guid.NewGuid(),
                EmployeeNumber = "EMP-DUP-01",
                FirstName = "First",
                LastName = "Driver",
                Username = "driver1",
                Email = "driver1@example.com",
                PasswordHash = "hash",
                IsActive = true
            },
            new User
            {
                Id = Guid.NewGuid(),
                EmployeeNumber = "EMP-DUP-01",
                FirstName = "Duplicate",
                LastName = "Driver",
                Username = "driver2",
                Email = "driver2@example.com",
                PasswordHash = "hash",
                IsActive = true
            });

        _db.TaskDeliveryDetails.Add(new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            RecipientName = "Client Alpha",
            RecipientContact = "09171110000",
            DeliveryAddress = "Makati Ave",
            CourierEmployeeId = "EMP-DUP-01",
            DmsWaybillNo = "WB-DUP-01",
            DmsStatus = "In Transit"
        });
        await _db.SaveChangesAsync();

        var service = CreateService();
        var result = await service.GetAllDeliveriesAsync();

        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data);
        var item = Assert.Single(result.Data, d => d.TaskId == taskId);
        Assert.Equal("EMP-DUP-01", item.CourierEmployeeId);
        Assert.False(string.IsNullOrWhiteSpace(item.CourierFullName));
    }

    [Fact]
    public async Task GetAllDeliveries_AugmentsPreDeliveryOperationalTasksWithoutDeliveryDetails()
    {
        var taskId = Guid.NewGuid();
        _db.Tasks.Add(new Models.Task
        {
            Id = taskId,
            Title = "[Pre-Delivery] Delivery to Marco Polo - Waybill WB-TASK-ONLY-01",
            Description = "Pre-delivery operational validation for DMS Waybill WB-TASK-ONLY-01",
            TaskNumber = "TSK-PD-99",
            Status = Backend.Models.Enums.TaskStatus.InProgress,
            Deadline = DateTime.UtcNow.AddDays(2)
        });
        await _db.SaveChangesAsync();

        var service = CreateService();
        var result = await service.GetAllDeliveriesAsync();

        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data);
        var item = Assert.Single(result.Data, d => d.TaskId == taskId);
        Assert.Equal("WB-TASK-ONLY-01", item.DmsWaybillNo);
        Assert.Equal("Marco Polo", item.RecipientName);
        Assert.Equal("In Transit", item.DmsStatus);
    }

    [Fact]
    public async Task ReviewTaskAsync_WhenApproved_CallsDmsAndUpdatesSyncStatus()
    {
        var reviewer = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "COORD-REVIEW",
            FirstName = "Chief",
            LastName = "Coordinator",
            Email = "chief@example.com",
            PasswordHash = "hash",
            Role = UserRole.Coordinator
        };
        _db.Users.Add(reviewer);

        var taskId = Guid.NewGuid();
        var task = new Models.Task
        {
            Id = taskId,
            Title = "Pre-delivery Validation for Juan",
            Description = "Validate package details",
            Status = Backend.Models.Enums.TaskStatus.DonePendingReview,
            CreatedById = reviewer.Id,
            Deadline = DateTime.UtcNow.AddDays(1)
        };
        _db.Tasks.Add(task);

        var detail = new TaskDeliveryDetail
        {
            TaskId = taskId,
            RecipientName = "Juan Santos",
            RecipientContact = "09170001234",
            DeliveryAddress = "Taguig City",
            DmsOrderId = 55,
            SyncStatus = "Pending"
        };
        _db.TaskDeliveryDetails.Add(detail);
        await _db.SaveChangesAsync();

        var mockHandler = new Mock<HttpMessageHandler>();
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.IsAny<HttpRequestMessage>(),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(new HttpResponseMessage
            {
                StatusCode = HttpStatusCode.Created,
                Content = JsonContent.Create(new
                {
                    waybillNo = "WB-2026-999001",
                    orderId = 55,
                    status = "Pending",
                    starsTaskId = taskId,
                    alreadyExisted = false
                })
            });

        var client = new HttpClient(mockHandler.Object);
        var dmsService = CreateService(client);

        var services = new ServiceCollection();
        services.AddScoped<IDmsIntegrationService>(_ => dmsService);
        var sp = services.BuildServiceProvider();

        var workflowService = new TaskWorkflowService(
            _db,
            _mockNotification.Object,
            _mockAudit.Object,
            sp);

        var result = await workflowService.ReviewTaskAsync(taskId, new ReviewTaskDTO { IsApproved = true }, reviewer.Id);

        Assert.True(result.IsSuccess);
        Assert.Equal("Task approved and officially closed", result.Message);

        var updatedTask = await _db.Tasks.FindAsync(taskId);
        Assert.NotNull(updatedTask);
        Assert.Equal(Backend.Models.Enums.TaskStatus.Completed, updatedTask.Status);
        Assert.True(updatedTask.IsApproved);

        var updatedDetail = await _db.TaskDeliveryDetails.FirstAsync(d => d.TaskId == taskId);
        Assert.Equal("Synced", updatedDetail.SyncStatus);
        Assert.Equal("WB-2026-999001", updatedDetail.DmsWaybillNo);
    }

    [Fact]
    public async Task ReviewTaskAsync_WhenDmsUnreachable_CompletesTaskWithWarning()
    {
        var reviewer = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "COORD-FAIL",
            FirstName = "Ops",
            LastName = "Lead",
            Email = "lead@example.com",
            PasswordHash = "hash",
            Role = UserRole.Coordinator
        };
        _db.Users.Add(reviewer);

        var taskId = Guid.NewGuid();
        var task = new Models.Task
        {
            Id = taskId,
            Title = "Pre-delivery Validation with Downstream Outage",
            Description = "DMS server offline",
            Status = Backend.Models.Enums.TaskStatus.DonePendingReview,
            CreatedById = reviewer.Id,
            Deadline = DateTime.UtcNow.AddDays(1)
        };
        _db.Tasks.Add(task);

        var detail = new TaskDeliveryDetail
        {
            TaskId = taskId,
            RecipientName = "Offline Recipient",
            RecipientContact = "09170009999",
            DeliveryAddress = "Makati City",
            DmsOrderId = 77,
            SyncStatus = "Pending"
        };
        _db.TaskDeliveryDetails.Add(detail);
        await _db.SaveChangesAsync();

        var mockHandler = new Mock<HttpMessageHandler>();
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.IsAny<HttpRequestMessage>(),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(new HttpResponseMessage
            {
                StatusCode = HttpStatusCode.InternalServerError,
                Content = new StringContent("Server Error")
            });

        var client = new HttpClient(mockHandler.Object);
        var dmsService = CreateService(client);

        var services = new ServiceCollection();
        services.AddScoped<IDmsIntegrationService>(_ => dmsService);
        var sp = services.BuildServiceProvider();

        var workflowService = new TaskWorkflowService(
            _db,
            _mockNotification.Object,
            _mockAudit.Object,
            sp);

        var result = await workflowService.ReviewTaskAsync(taskId, new ReviewTaskDTO { IsApproved = true }, reviewer.Id);

        // Non-blocking: task approval succeeds
        Assert.True(result.IsSuccess);
        Assert.Contains("Task approved internally, but DMS sync failed", result.Message);

        var updatedTask = await _db.Tasks.FindAsync(taskId);
        Assert.NotNull(updatedTask);
        Assert.Equal(Backend.Models.Enums.TaskStatus.Completed, updatedTask.Status);
        Assert.True(updatedTask.IsApproved);

        var updatedDetail = await _db.TaskDeliveryDetails.FirstAsync(d => d.TaskId == taskId);
        Assert.Equal("Failed", updatedDetail.SyncStatus);
    }

    [Fact]
    public async Task ReviewTaskAsync_WhenRejected_DoesNotCallDms()
    {
        var reviewer = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "COORD-REJ",
            FirstName = "Strict",
            LastName = "Reviewer",
            Email = "strict@example.com",
            PasswordHash = "hash",
            Role = UserRole.Coordinator
        };
        _db.Users.Add(reviewer);

        var taskId = Guid.NewGuid();
        var task = new Models.Task
        {
            Id = taskId,
            Title = "Task with Invalid Documents",
            Description = "Rework needed",
            Status = Backend.Models.Enums.TaskStatus.DonePendingReview,
            CreatedById = reviewer.Id,
            Deadline = DateTime.UtcNow.AddDays(1)
        };
        _db.Tasks.Add(task);

        var detail = new TaskDeliveryDetail
        {
            TaskId = taskId,
            RecipientName = "Rework Recipient",
            RecipientContact = "09170008888",
            DeliveryAddress = "Pasig City",
            DmsOrderId = 88,
            SyncStatus = "Pending"
        };
        _db.TaskDeliveryDetails.Add(detail);
        await _db.SaveChangesAsync();

        var mockHandler = new Mock<HttpMessageHandler>();
        var client = new HttpClient(mockHandler.Object);
        var dmsService = CreateService(client);

        var services = new ServiceCollection();
        services.AddScoped<IDmsIntegrationService>(_ => dmsService);
        var sp = services.BuildServiceProvider();

        var workflowService = new TaskWorkflowService(
            _db,
            _mockNotification.Object,
            _mockAudit.Object,
            sp);

        var result = await workflowService.ReviewTaskAsync(taskId, new ReviewTaskDTO { IsApproved = false, Remarks = "Please attach valid ID" }, reviewer.Id);

        Assert.True(result.IsSuccess);
        var updatedTask = await _db.Tasks.FindAsync(taskId);
        Assert.NotNull(updatedTask);
        Assert.Equal(Backend.Models.Enums.TaskStatus.InProgress, updatedTask.Status);
        Assert.False(updatedTask.IsApproved);

        // Http was never called
        mockHandler.Protected().Verify(
            "SendAsync",
            Times.Never(),
            ItExpr.IsAny<HttpRequestMessage>(),
            ItExpr.IsAny<CancellationToken>());
    }

    private DmsIntegrationController CreateController(DmsIntegrationService? service = null, ClaimsPrincipal? user = null, string? apiKey = null)
    {
        var dmsService = service ?? CreateService();
        var loggerMock = new Mock<ILogger<DmsIntegrationController>>();
        var controller = new DmsIntegrationController(dmsService, _db, Options.Create(_settings), loggerMock.Object);

        var httpContext = new DefaultHttpContext();
        if (user != null)
        {
            httpContext.User = user;
        }
        if (!string.IsNullOrEmpty(apiKey))
        {
            httpContext.Request.Headers[DmsIntegrationService.ApiKeyHeaderName] = apiKey;
        }

        controller.ControllerContext = new ControllerContext
        {
            HttpContext = httpContext
        };

        return controller;
    }

    private static ClaimsPrincipal CreateUserPrincipal(string roleName, string? roleClaimType = null)
    {
        var claimType = roleClaimType ?? ClaimTypes.Role;
        var identity = new ClaimsIdentity(new[]
        {
            new Claim(ClaimTypes.NameIdentifier, Guid.NewGuid().ToString()),
            new Claim(claimType, roleName)
        }, "TestAuth");
        return new ClaimsPrincipal(identity);
    }

    [Fact]
    public async Task D59_TC01_GetPerformanceSummary_AllowsCoordinatorUser()
    {
        var user = CreateUserPrincipal("Coordinator");
        var controller = CreateController(user: user);

        var response = await controller.GetPerformanceSummary(null);

        var okResult = Assert.IsType<OkObjectResult>(response);
        var apiRes = Assert.IsType<ApiResponseDTO<DmsPerformanceSummaryDTO>>(okResult.Value);
        Assert.True(apiRes.IsSuccess);
    }

    [Fact]
    public async Task D59_TC02_GetPerformanceSummary_AllowsManagerUser()
    {
        var user = CreateUserPrincipal("Manager");
        var controller = CreateController(user: user);

        var response = await controller.GetPerformanceSummary(null);

        var okResult = Assert.IsType<OkObjectResult>(response);
        var apiRes = Assert.IsType<ApiResponseDTO<DmsPerformanceSummaryDTO>>(okResult.Value);
        Assert.True(apiRes.IsSuccess);
    }

    [Fact]
    public async Task D59_TC01_GetPerformanceSummary_AllowsAdminAndSystemAdminUsers()
    {
        var adminUser = CreateUserPrincipal("Admin");
        var controllerAdmin = CreateController(user: adminUser);
        var resAdmin = await controllerAdmin.GetPerformanceSummary(null);
        Assert.IsType<OkObjectResult>(resAdmin);

        var sysAdminUser = CreateUserPrincipal("SystemAdmin", "role");
        var controllerSysAdmin = CreateController(user: sysAdminUser);
        var resSysAdmin = await controllerSysAdmin.GetPerformanceSummary(null);
        Assert.IsType<OkObjectResult>(resSysAdmin);
    }

    [Fact]
    public async Task D59_TC03_GetPerformanceSummary_AllowsM2MApiKey()
    {
        var controller = CreateController(apiKey: "test-inbound-key");

        var response = await controller.GetPerformanceSummary(null);

        var okResult = Assert.IsType<OkObjectResult>(response);
        var apiRes = Assert.IsType<ApiResponseDTO<DmsPerformanceSummaryDTO>>(okResult.Value);
        Assert.True(apiRes.IsSuccess);
    }

    [Fact]
    public async Task D59_GetPerformanceSummary_RejectsUnauthorizedUser()
    {
        var courierUser = CreateUserPrincipal("Courier");
        var controllerCourier = CreateController(user: courierUser);
        var resCourier = await controllerCourier.GetPerformanceSummary(null);
        Assert.IsType<UnauthorizedObjectResult>(resCourier);

        var controllerAnon = CreateController();
        var resAnon = await controllerAnon.GetPerformanceSummary(null);
        Assert.IsType<UnauthorizedObjectResult>(resAnon);
    }

    [Fact]
    public async Task D59_TC04_TC05_TC06_GetPerformanceSummary_CaseInsensitiveStatuses_DeliveredAndCompleted()
    {
        var service = CreateService();

        var statuses = new[] { "delivered", "DELIVERED", "completed", "COMPLETED" };
        int idx = 1;
        foreach (var st in statuses)
        {
            var tid = Guid.NewGuid();
            var task = new Backend.Models.Task
            {
                Id = tid,
                Title = $"Task {idx}",
                Deadline = DateTime.UtcNow.AddHours(2),
                Status = Backend.Models.Enums.TaskStatus.InProgress,
                CreatedAt = DateTime.UtcNow.AddHours(-1)
            };
            var delivery = new TaskDeliveryDetail
            {
                Id = Guid.NewGuid(),
                TaskId = tid,
                Task = task,
                RecipientName = $"Recipient {idx}",
                RecipientContact = "09171234567",
                DeliveryAddress = "Metro Manila",
                DmsWaybillNo = $"WB-CASE-0{idx}",
                DmsStatus = st,
                CourierEmployeeId = $"DRV-00{idx}",
                CreatedAt = DateTime.UtcNow.AddHours(-1),
                DmsLastSyncedAt = DateTime.UtcNow.AddMinutes(-10)
            };
            _db.Tasks.Add(task);
            _db.TaskDeliveryDetails.Add(delivery);
            idx++;
        }

        // Add non-delivered task that should NOT match
        var ignoredTid = Guid.NewGuid();
        var ignoredTask = new Backend.Models.Task
        {
            Id = ignoredTid,
            Title = "In Transit Task",
            Deadline = DateTime.UtcNow.AddHours(2),
            Status = Backend.Models.Enums.TaskStatus.InProgress
        };
        var ignoredDelivery = new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = ignoredTid,
            Task = ignoredTask,
            RecipientName = "Pending Person",
            RecipientContact = "09170000000",
            DeliveryAddress = "Metro Manila",
            DmsWaybillNo = "WB-IGNORED-01",
            DmsStatus = "In_Transit",
            CreatedAt = DateTime.UtcNow
        };
        _db.Tasks.Add(ignoredTask);
        _db.TaskDeliveryDetails.Add(ignoredDelivery);

        await _db.SaveChangesAsync();

        var summary = await service.GetPerformanceSummaryAsync();
        Assert.True(summary.IsSuccess);
        Assert.Equal(4, summary.Data!.TotalDeliveries);
        Assert.Contains(summary.Data.Records, r => r.WaybillNo == "WB-CASE-01");
        Assert.Contains(summary.Data.Records, r => r.WaybillNo == "WB-CASE-02");
        Assert.Contains(summary.Data.Records, r => r.WaybillNo == "WB-CASE-03");
        Assert.Contains(summary.Data.Records, r => r.WaybillNo == "WB-CASE-04");
        Assert.DoesNotContain(summary.Data.Records, r => r.WaybillNo == "WB-IGNORED-01");
    }

    [Fact]
    public async Task D59_TC07_GetPerformanceSummary_DeduplicatesWaybillsBetweenBatchAndLiveTasks()
    {
        var service = CreateService();

        _db.DmsDeliveryPerformances.Add(new DmsDeliveryPerformance
        {
            WaybillNo = "WB-DUP-01",
            DriverId = "EMP-001",
            CompletedAt = DateTime.UtcNow.AddHours(-1),
            SlaTargetAt = DateTime.UtcNow.AddHours(1),
            IsOnTime = true,
            ReceivedAt = DateTime.UtcNow
        });

        var tid = Guid.NewGuid();
        var task = new Backend.Models.Task
        {
            Id = tid,
            Title = "Duplicate Task",
            Deadline = DateTime.UtcNow.AddHours(2),
            Status = Backend.Models.Enums.TaskStatus.Completed
        };
        _db.Tasks.Add(task);
        _db.TaskDeliveryDetails.Add(new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = tid,
            Task = task,
            RecipientName = "Maria Dup",
            RecipientContact = "09170001111",
            DeliveryAddress = "Quezon City",
            DmsWaybillNo = "WB-DUP-01", // Duplicate waybill
            DmsStatus = "delivered",
            CourierEmployeeId = "EMP-001"
        });

        await _db.SaveChangesAsync();

        var summary = await service.GetPerformanceSummaryAsync();
        Assert.True(summary.IsSuccess);
        Assert.Equal(1, summary.Data!.TotalDeliveries);
        Assert.Single(summary.Data.Records, r => r.WaybillNo == "WB-DUP-01");
    }

    [Fact]
    public async Task D59_TC08_GetPerformanceSummary_ResolvesDriverNamesWithFallback()
    {
        var service = CreateService();

        var driverUser = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "EMP-MATCH-01",
            FirstName = "Carlos",
            LastName = "Santos",
            Email = "csantos@example.com",
            Username = "csantos",
            PasswordHash = "hash",
            Role = UserRole.Courier,
            IsActive = true,
            IsDeactivated = false
        };
        _db.Users.Add(driverUser);

        // Record with driver in Users
        _db.DmsDeliveryPerformances.Add(new DmsDeliveryPerformance
        {
            WaybillNo = "WB-DRV-01",
            DriverId = "EMP-MATCH-01",
            CompletedAt = DateTime.UtcNow.AddHours(-1),
            SlaTargetAt = DateTime.UtcNow.AddHours(1),
            IsOnTime = true,
            ReceivedAt = DateTime.UtcNow
        });

        // Record from TaskDeliveryDetails with CourierFullName
        var tid = Guid.NewGuid();
        var task = new Backend.Models.Task
        {
            Id = tid,
            Title = "Named Courier Task",
            Deadline = DateTime.UtcNow.AddHours(2),
            Status = Backend.Models.Enums.TaskStatus.Completed
        };
        _db.Tasks.Add(task);
        _db.TaskDeliveryDetails.Add(new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = tid,
            Task = task,
            RecipientName = "Test Recipient",
            RecipientContact = "09172223333",
            DeliveryAddress = "Taguig",
            DmsWaybillNo = "WB-DRV-02",
            DmsStatus = "delivered",
            CourierFullName = "Ramon Magsaysay",
            CourierEmployeeId = "EXT-COURIER-99"
        });

        // Record with raw driver ID only
        _db.DmsDeliveryPerformances.Add(new DmsDeliveryPerformance
        {
            WaybillNo = "WB-DRV-03",
            DriverId = "UNKNOWN-COURIER-77",
            CompletedAt = DateTime.UtcNow.AddHours(-1),
            SlaTargetAt = DateTime.UtcNow.AddHours(1),
            IsOnTime = true,
            ReceivedAt = DateTime.UtcNow
        });

        await _db.SaveChangesAsync();

        var summary = await service.GetPerformanceSummaryAsync();
        Assert.True(summary.IsSuccess);

        var r1 = summary.Data!.Records.First(r => r.WaybillNo == "WB-DRV-01");
        Assert.Equal("Carlos Santos", r1.DriverName);
        Assert.True(r1.DriverIsActive);

        var r2 = summary.Data.Records.First(r => r.WaybillNo == "WB-DRV-02");
        Assert.Equal("Ramon Magsaysay", r2.DriverName);

        var r3 = summary.Data.Records.First(r => r.WaybillNo == "WB-DRV-03");
        Assert.Equal("UNKNOWN-COURIER-77", r3.DriverName);
    }

    [Fact]
    public async Task D59_TC09_ReceivePerformanceBatch_PersistsAndUpsertsRecords()
    {
        var controller = CreateController(apiKey: "test-inbound-key");

        var batch = new DmsPerformanceBatchDTO
        {
            GeneratedAt = DateTime.UtcNow,
            Records = new List<DmsPerformanceRecordDTO>
            {
                new DmsPerformanceRecordDTO
                {
                    WaybillNo = "WB-BATCH-01",
                    DriverId = "EMP-008",
                    StarsTaskId = Guid.NewGuid(),
                    CompletedAt = DateTime.UtcNow.AddHours(-2),
                    SlaTargetAt = DateTime.UtcNow.AddHours(1),
                    IsOnTime = true
                },
                new DmsPerformanceRecordDTO
                {
                    WaybillNo = "WB-BATCH-02",
                    DriverId = "EMP-009",
                    StarsTaskId = Guid.NewGuid(),
                    CompletedAt = DateTime.UtcNow.AddHours(2),
                    SlaTargetAt = DateTime.UtcNow.AddHours(1),
                    IsOnTime = false
                }
            }
        };

        var response = await controller.ReceivePerformanceBatch(batch);
        var okResult = Assert.IsType<OkObjectResult>(response);
        var apiRes = Assert.IsType<ApiResponseDTO<int>>(okResult.Value);
        Assert.True(apiRes.IsSuccess);
        Assert.Equal(2, apiRes.Data);

        var saved1 = await _db.DmsDeliveryPerformances.FirstOrDefaultAsync(p => p.WaybillNo == "WB-BATCH-01");
        Assert.NotNull(saved1);
        Assert.Equal("EMP-008", saved1.DriverId);
        Assert.True(saved1.IsOnTime);

        var saved2 = await _db.DmsDeliveryPerformances.FirstOrDefaultAsync(p => p.WaybillNo == "WB-BATCH-02");
        Assert.NotNull(saved2);
        Assert.Equal("EMP-009", saved2.DriverId);
        Assert.False(saved2.IsOnTime);
    }

    [Fact]
    public async Task ProcessFailureFollowUpAsync_UpdatesExistingPreDeliveryTaskInPlace_WhenTaskExists()
    {
        var coord = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "COORD-001",
            Email = "coord@test.com",
            FirstName = "Maria",
            LastName = "Santos",
            Role = UserRole.Coordinator,
            AvailabilityStatus = AvailabilityStatus.Active,
            IsActive = true
        };
        _db.Users.Add(coord);
        var (originalId, _) = await SeedPreDeliveryTaskAsync("WB-FAIL-001", coord.Id,
            Backend.Models.Enums.TaskStatus.Completed, "Delivered");
        var taskCountBefore = await _db.Tasks.CountAsync();
        var detailCountBefore = await _db.TaskDeliveryDetails.CountAsync();
        var service = CreateService();

        var result = await service.ProcessFailureFollowUpAsync(new DmsFailureFollowUpDTO
        {
            WaybillNo = "WB-FAIL-001",
            StarsTaskId = originalId,
            FailureType = "Failed Delivery",
            FailureReason = "Customer Unreachable",
            AttemptCount = 1,
            DriverId = "DRV-100",
            DriverName = "Pedro Driver"
        });

        Assert.True(result.IsSuccess);
        Assert.Equal("UpdatedExistingTask", result.Data!.ActionTaken);
        Assert.Equal(originalId, result.Data.FollowUpTaskId);
        Assert.Equal(coord.Id, result.Data.AssignedCoordinatorId);

        // No duplicate task / delivery detail
        Assert.Equal(taskCountBefore, await _db.Tasks.CountAsync());
        Assert.Equal(detailCountBefore, await _db.TaskDeliveryDetails.CountAsync());
        Assert.False(await _db.Tasks.AnyAsync(t => t.Title.StartsWith("Delivery Follow-up - ")));

        var task = await _db.Tasks.AsNoTracking().SingleAsync(t => t.Id == originalId);
        Assert.Equal(Backend.Models.Enums.TaskStatus.InProgress, task.Status);
        Assert.Equal(PriorityLevel.High, task.PriorityLevel);
        Assert.NotNull(task.RevisedDeadline);
        Assert.True(task.RevisedDeadline >= DateTime.UtcNow.AddDays(2).AddMinutes(-1));

        var detail = await _db.TaskDeliveryDetails.AsNoTracking().SingleAsync(d => d.TaskId == originalId);
        Assert.Equal("Failed", detail.DmsStatus);
        Assert.Equal("Customer Unreachable", detail.DmsFailureReason);
        Assert.Equal("DRV-100", detail.CourierEmployeeId);

        var comment = await _db.TaskComments.SingleAsync(c => c.TaskId == originalId);
        Assert.StartsWith("[Failure Follow-up Logged]", comment.Content);
        Assert.Contains("Customer Unreachable", comment.Content);

        // Existing assignee is notified; no extra assignment is created
        Assert.Equal(1, await _db.TaskAssignments.CountAsync(a => a.TaskId == originalId));
        _mockNotification.Verify(n => n.SendNotificationAsync(
            coord.Id,
            It.IsAny<NotificationType>(),
            It.IsAny<string>(),
            It.IsAny<string>(),
            originalId), Times.Once);
    }

    [Fact]
    public async Task ProcessFailureFollowUpAsync_MatchesExistingTaskByWaybill_WhenStarsTaskIdIsUnknown()
    {
        var coordId = Guid.NewGuid();
        var (originalId, _) = await SeedPreDeliveryTaskAsync("WB-FAIL-BYWB", coordId);
        var service = CreateService();

        var result = await service.ProcessFailureFollowUpAsync(new DmsFailureFollowUpDTO
        {
            WaybillNo = "WB-FAIL-BYWB",
            StarsTaskId = Guid.NewGuid(),
            FailureReason = "House closed",
            AttemptCount = 1
        });

        Assert.True(result.IsSuccess);
        Assert.Equal(originalId, result.Data!.FollowUpTaskId);
        Assert.Equal(1, await _db.Tasks.CountAsync());
    }

    [Fact]
    public async Task ProcessFailureFollowUpAsync_CreatesAutonomousTask_WhenNoStarsTaskExistsForWaybill()
    {
        var coord = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "COORD-ORPHAN",
            Email = "coord-orphan@test.com",
            FirstName = "Maria",
            LastName = "Santos",
            Role = UserRole.Coordinator,
            AvailabilityStatus = AvailabilityStatus.Active,
            IsActive = true
        };
        _db.Users.Add(coord);
        await _db.SaveChangesAsync();
        var service = CreateService();

        var result = await service.ProcessFailureFollowUpAsync(new DmsFailureFollowUpDTO
        {
            WaybillNo = "WB-ORPHAN-001",
            StarsTaskId = Guid.NewGuid(),
            FailureType = "Failed Delivery",
            FailureReason = "Customer Unreachable",
            AttemptCount = 1,
            DriverId = "DRV-100",
            DriverName = "Pedro Driver"
        });

        Assert.True(result.IsSuccess);
        Assert.Equal("CreatedTask", result.Data!.ActionTaken);
        Assert.Equal(coord.Id, result.Data.AssignedCoordinatorId);

        var followUpTask = await _db.Tasks.FindAsync(result.Data.FollowUpTaskId);
        Assert.NotNull(followUpTask);
        Assert.StartsWith("Delivery Follow-up - WB-ORPHAN-001", followUpTask.Title);
        Assert.Equal(Backend.Models.Enums.TaskStatus.NotStarted, followUpTask.Status);
        Assert.Equal(PriorityLevel.High, followUpTask.PriorityLevel);
        Assert.Equal(1, await _db.TaskDeliveryDetails.CountAsync(d => d.TaskId == followUpTask.Id && d.DmsWaybillNo == "WB-ORPHAN-001"));
        Assert.Contains("Customer Unreachable", (await _db.TaskComments.SingleAsync(c => c.TaskId == followUpTask.Id)).Content);

        _mockNotification.Verify(n => n.SendNotificationAsync(
            coord.Id,
            NotificationType.TaskAssigned,
            It.IsAny<string>(),
            It.IsAny<string>(),
            followUpTask.Id), Times.Once);
    }

    [Fact]
    public async Task ProcessFailureFollowUpAsync_AppendsRemark_WhenOpenFollowUpAlreadyExists()
    {
        // Arrange
        var coord = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "COORD-002",
            Email = "coord2@test.com",
            FirstName = "Elena",
            LastName = "Reyes",
            Role = UserRole.Coordinator,
            AvailabilityStatus = AvailabilityStatus.Active,
            IsActive = true
        };
        _db.Users.Add(coord);
        await _db.SaveChangesAsync();

        var service = CreateService();

        var dto1 = new DmsFailureFollowUpDTO
        {
            WaybillNo = "WB-DEDUP-001",
            StarsTaskId = Guid.NewGuid(),
            FailureType = "Failed Delivery",
            FailureReason = "House closed",
            AttemptCount = 1,
            DriverId = "DRV-101",
            DriverName = "Driver One"
        };

        // First attempt creates task
        var res1 = await service.ProcessFailureFollowUpAsync(dto1);
        Assert.True(res1.IsSuccess);
        Assert.Equal("CreatedTask", res1.Data!.ActionTaken);
        var followUpTaskId = res1.Data.FollowUpTaskId;

        var dto2 = new DmsFailureFollowUpDTO
        {
            WaybillNo = "WB-DEDUP-001",
            StarsTaskId = dto1.StarsTaskId,
            FailureType = "Failed Delivery",
            FailureReason = "Incorrect address provided",
            AttemptCount = 2,
            DriverId = "DRV-102",
            DriverName = "Driver Two"
        };

        // Act - Second attempt should deduplicate and append remark
        var res2 = await service.ProcessFailureFollowUpAsync(dto2);

        // Assert
        Assert.True(res2.IsSuccess);
        Assert.NotNull(res2.Data);
        Assert.Equal("AddedRemark", res2.Data.ActionTaken);
        Assert.Equal(followUpTaskId, res2.Data.FollowUpTaskId);

        // Verify comments count is 2 (initial + second attempt)
        var comments = await _db.TaskComments.Where(c => c.TaskId == followUpTaskId).ToListAsync();
        Assert.Equal(2, comments.Count);
        Assert.Contains(comments, c => c.Content.Contains("Incorrect address provided") && c.Content.Contains("Attempt #2"));

        // Verify priority escalated to Urgent on Attempt #2
        var followUpTask = await _db.Tasks.FindAsync(followUpTaskId);
        Assert.NotNull(followUpTask);
        Assert.Equal(PriorityLevel.Urgent, followUpTask.PriorityLevel);
    }

    [Fact]
    public async Task Controller_ReceiveFailureFollowUp_RejectsUnauthorized()
    {
        // Arrange
        var controller = CreateController();
        controller.ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext()
        };

        var dto = new DmsFailureFollowUpDTO
        {
            WaybillNo = "WB-UNAUTH-01",
            StarsTaskId = Guid.NewGuid(),
            FailureType = "Failed Delivery",
            FailureReason = "Refused"
        };

        // Act (no API key)
        var response = await controller.ReceiveFailureFollowUp(dto);

        // Assert
        Assert.IsType<UnauthorizedObjectResult>(response);
    }

    [Fact]
    public async Task Controller_ReceiveFailureFollowUp_SucceedsWithValidApiKey()
    {
        // Arrange
        var coord = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "COORD-003",
            Email = "coord3@test.com",
            FirstName = "Carlo",
            LastName = "Aquino",
            Role = UserRole.Coordinator,
            AvailabilityStatus = AvailabilityStatus.Active,
            IsActive = true
        };
        _db.Users.Add(coord);
        await _db.SaveChangesAsync();

        var controller = CreateController();
        var httpContext = new DefaultHttpContext();
        httpContext.Request.Headers[DmsIntegrationService.ApiKeyHeaderName] = "test-inbound-key";
        controller.ControllerContext = new ControllerContext { HttpContext = httpContext };

        var dto = new DmsFailureFollowUpDTO
        {
            WaybillNo = "WB-AUTH-001",
            StarsTaskId = Guid.NewGuid(),
            FailureType = "Failed Delivery",
            FailureReason = "Refused acceptance",
            AttemptCount = 1
        };

        // Act
        var response = await controller.ReceiveFailureFollowUp(dto);

        // Assert
        var okResult = Assert.IsType<OkObjectResult>(response);
        var apiRes = Assert.IsType<ApiResponseDTO<DmsFailureFollowUpResponseDTO>>(okResult.Value);
        Assert.True(apiRes.IsSuccess);
        Assert.Equal("CreatedTask", apiRes.Data!.ActionTaken);
        Assert.Equal("WB-AUTH-001", apiRes.Data.WaybillNo);
    }

    [Fact]
    public async Task ProcessStatusUpdate_PersistsDriverNameAndPodImage()
    {
        var taskId = Guid.NewGuid();
        var task = new Models.Task
        {
            Id = taskId,
            Title = "Integ 2 Driver & POD",
            Deadline = DateTime.UtcNow.AddDays(1)
        };
        _db.Tasks.Add(task);
        _db.TaskDeliveryDetails.Add(new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            RecipientName = "Client",
            RecipientContact = "09170001111",
            DeliveryAddress = "Manila",
            DmsWaybillNo = "WB-INT2-POD-01"
        });
        await _db.SaveChangesAsync();

        var service = CreateService();
        var res = await service.ProcessStatusUpdateAsync(new DmsStatusWebhookDTO
        {
            WaybillNo = "WB-INT2-POD-01",
            StarsTaskId = taskId,
            Status = "Delivered",
            DmsStatus = "Delivered",
            DriverId = "DRV-999",
            DriverName = "Juan Dela Cruz",
            PodImage = "data:image/png;base64,iVBORw0KGgo=",
            Timestamp = DateTime.UtcNow
        });

        Assert.True(res.IsSuccess);
        var detail = await _db.TaskDeliveryDetails.FirstAsync(d => d.TaskId == taskId);
        Assert.Equal("Juan Dela Cruz", detail.CourierFullName);
        var pod = await _db.TaskAttachments.FirstOrDefaultAsync(a => a.TaskId == taskId && a.Description!.Contains("Proof of Delivery"));
        Assert.NotNull(pod);
        Assert.Equal("data:image/png;base64,iVBORw0KGgo=", pod!.FilePath);
    }

    [Fact]
    public async Task ProcessPerformanceBatch_BackfillsDriverNameAndResolvesInSummary()
    {
        var taskId = Guid.NewGuid();
        _db.Tasks.Add(new Models.Task { Id = taskId, Title = "Integ 3 Batch", Deadline = DateTime.UtcNow.AddDays(1) });
        _db.TaskDeliveryDetails.Add(new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            RecipientName = "Client",
            RecipientContact = "09170001111",
            DeliveryAddress = "Manila",
            DmsWaybillNo = "WB-INT3-DRV-01",
            DmsStatus = "In Transit"
        });
        await _db.SaveChangesAsync();

        var service = CreateService();
        var batchRes = await service.ProcessPerformanceBatchAsync(new DmsPerformanceBatchDTO
        {
            Records =
            {
                new DmsPerformanceRecordDTO
                {
                    WaybillNo = "WB-INT3-DRV-01",
                    StarsTaskId = taskId,
                    DriverId = "DRV-888",
                    DriverName = "Pedro Penduko",
                    CompletedAt = DateTime.UtcNow,
                    SlaTargetAt = DateTime.UtcNow.AddHours(2),
                    IsOnTime = true
                }
            }
        });

        Assert.True(batchRes.IsSuccess);
        Assert.Equal(1, batchRes.Data);

        var summaryRes = await service.GetPerformanceSummaryAsync();
        Assert.True(summaryRes.IsSuccess);
        var rec = Assert.Single(summaryRes.Data!.Records, r => r.WaybillNo == "WB-INT3-DRV-01");
        Assert.Equal("Pedro Penduko", rec.DriverName);
    }

    // ─── Phase 6: Defect 1 & Defect 2 Verification Tests ───────────────────────

    [Fact]
    public async Task ProcessPerformanceBatch_PersistsDriverNameForDmsOnlyDriver_WithoutTaskDeliveryDetailOrUser()
    {
        var service = CreateService();
        var batchRes = await service.ProcessPerformanceBatchAsync(new DmsPerformanceBatchDTO
        {
            Records =
            {
                new DmsPerformanceRecordDTO
                {
                    WaybillNo = "WB-DMS-ONLY-001",
                    DriverId = "DRV-001",
                    DriverName = "Carlos Mendoza",
                    CompletedAt = DateTime.UtcNow,
                    SlaTargetAt = DateTime.UtcNow.AddHours(2),
                    IsOnTime = true
                }
            }
        });

        Assert.True(batchRes.IsSuccess);
        var perf = await _db.DmsDeliveryPerformances.FirstOrDefaultAsync(p => p.WaybillNo == "WB-DMS-ONLY-001");
        Assert.NotNull(perf);
        Assert.Equal("Carlos Mendoza", perf!.DriverName);

        var summaryRes = await service.GetPerformanceSummaryAsync();
        Assert.True(summaryRes.IsSuccess);
        var rec = Assert.Single(summaryRes.Data!.Records, r => r.WaybillNo == "WB-DMS-ONLY-001");
        Assert.Equal("Carlos Mendoza", rec.DriverName);
    }

    [Fact]
    public async Task GetPerformanceSummary_ResolvesUsersCaseInsensitively_AndExtraDetailsDrivers()
    {
        _db.Users.Add(new User
        {
            Id = Guid.NewGuid(),
            Email = "emp010@stars.local",
            FirstName = "Elena",
            LastName = "Reyes",
            EmployeeNumber = "EMP-010",
            Role = UserRole.Courier,
            IsActive = true
        });

        var extraTaskId = Guid.NewGuid();
        _db.Tasks.Add(new Models.Task { Id = extraTaskId, Title = "Extra Detail Task", Deadline = DateTime.UtcNow.AddDays(1) });
        _db.TaskDeliveryDetails.Add(new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = extraTaskId,
            RecipientName = "Client",
            RecipientContact = "09170001111",
            DeliveryAddress = "Manila",
            DmsWaybillNo = "WB-EXTRA-010",
            CourierEmployeeId = "emp-010",
            DmsStatus = "In Transit"
        });

        _db.DmsDeliveryPerformances.Add(new DmsDeliveryPerformance
        {
            Id = Guid.NewGuid(),
            WaybillNo = "WB-EXTRA-010",
            DriverId = null,
            CompletedAt = DateTime.UtcNow,
            SlaTargetAt = DateTime.UtcNow.AddHours(1),
            IsOnTime = true
        });
        await _db.SaveChangesAsync();

        var service = CreateService();
        var summaryRes = await service.GetPerformanceSummaryAsync();
        Assert.True(summaryRes.IsSuccess);
        var rec = Assert.Single(summaryRes.Data!.Records, r => r.WaybillNo == "WB-EXTRA-010");
        Assert.Equal("Elena Reyes", rec.DriverName);
    }

    [Fact]
    public async Task GetPerformanceSummary_NeverEmitsFieldCourier_ReturnsUnassignedOnlyWhenEmpty()
    {
        _db.DmsDeliveryPerformances.Add(new DmsDeliveryPerformance
        {
            Id = Guid.NewGuid(),
            WaybillNo = "WB-UNASSIGNED-001",
            DriverId = "Field Courier",
            DriverName = "Field Courier",
            CompletedAt = DateTime.UtcNow,
            SlaTargetAt = DateTime.UtcNow.AddHours(1),
            IsOnTime = true
        });
        await _db.SaveChangesAsync();

        var service = CreateService();
        var summaryRes = await service.GetPerformanceSummaryAsync();
        Assert.True(summaryRes.IsSuccess);
        var rec = Assert.Single(summaryRes.Data!.Records, r => r.WaybillNo == "WB-UNASSIGNED-001");
        Assert.DoesNotContain("Field Courier", rec.DriverName, StringComparison.OrdinalIgnoreCase);
        Assert.Equal("Unassigned", rec.DriverName);
    }

    [Fact]
    public async Task GetPerformanceSummary_CacheHitsAndInvalidatesOnBatchAndStatusUpdate()
    {
        var service = CreateService();
        var first = await service.GetPerformanceSummaryAsync();
        Assert.True(first.IsSuccess);
        var initialCount = first.Data!.Records.Count;

        // Batch write should invalidate cache immediately
        await service.ProcessPerformanceBatchAsync(new DmsPerformanceBatchDTO
        {
            Records =
            {
                new DmsPerformanceRecordDTO
                {
                    WaybillNo = "WB-CACHE-INV-01",
                    DriverId = "DRV-777",
                    DriverName = "Cache Tester",
                    CompletedAt = DateTime.UtcNow,
                    SlaTargetAt = DateTime.UtcNow.AddHours(1),
                    IsOnTime = true
                }
            }
        });

        var second = await service.GetPerformanceSummaryAsync();
        Assert.True(second.IsSuccess);
        Assert.Equal(initialCount + 1, second.Data!.Records.Count);
    }

    [Fact]
    public async Task ProcessStatusUpdate_PersistsLargeBase64Pod_AndUpdatesExistingPodWithValidUploader()
    {
        var creatorId = Guid.NewGuid();
        _db.Users.Add(new User
        {
            Id = creatorId,
            Email = "coord@stars.local",
            FirstName = "Coord",
            LastName = "User",
            EmployeeNumber = "COORD-01",
            Role = UserRole.Coordinator,
            IsActive = true
        });

        var taskId = Guid.NewGuid();
        _db.Tasks.Add(new Models.Task { Id = taskId, Title = "Large POD Task", CreatedById = creatorId, Deadline = DateTime.UtcNow.AddDays(1) });
        _db.TaskDeliveryDetails.Add(new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            RecipientName = "Client",
            RecipientContact = "09170001111",
            DeliveryAddress = "Manila",
            DmsWaybillNo = "WB-LARGE-POD-01"
        });
        await _db.SaveChangesAsync();

        var largeBase64 = "data:image/jpeg;base64," + new string('A', 6000);
        var service = CreateService();

        var res1 = await service.ProcessStatusUpdateAsync(new DmsStatusWebhookDTO
        {
            WaybillNo = "WB-LARGE-POD-01",
            StarsTaskId = taskId,
            Status = "Delivered",
            DmsStatus = "Delivered",
            DriverId = "DRV-500",
            DriverName = "Marco Polo",
            PodImage = largeBase64,
            Timestamp = DateTime.UtcNow
        });
        Assert.True(res1.IsSuccess);

        var pod1 = await _db.TaskAttachments.FirstOrDefaultAsync(a => a.TaskId == taskId && a.Description!.Contains("Proof of Delivery"));
        Assert.NotNull(pod1);
        Assert.NotEqual(Guid.Empty, pod1!.UploadedById);
        Assert.Equal(largeBase64, pod1.FilePath);

        // Re-upload updated POD
        var updatedBase64 = "data:image/png;base64," + new string('B', 7000);
        var res2 = await service.ProcessStatusUpdateAsync(new DmsStatusWebhookDTO
        {
            WaybillNo = "WB-LARGE-POD-01",
            StarsTaskId = taskId,
            Status = "Delivered",
            DmsStatus = "Delivered",
            PodImage = updatedBase64,
            Timestamp = DateTime.UtcNow
        });
        Assert.True(res2.IsSuccess);

        var pod2 = await _db.TaskAttachments.FirstOrDefaultAsync(a => a.TaskId == taskId && a.Description!.Contains("Proof of Delivery"));
        Assert.Equal(updatedBase64, pod2!.FilePath);
    }

    [Fact]
    public async Task SyncDeliveryStatusForTask_AlreadyDelivered_ReturnsCourierAndPod_AndBackfillsIfMissing()
    {
        var creatorId = Guid.NewGuid();
        _db.Users.Add(new User
        {
            Id = creatorId,
            Email = "coord2@stars.local",
            FirstName = "Coord",
            LastName = "Two",
            EmployeeNumber = "COORD-02",
            Role = UserRole.Coordinator,
            IsActive = true
        });

        var taskId = Guid.NewGuid();
        _db.Tasks.Add(new Models.Task { Id = taskId, Title = "Delivered Sync Task", CreatedById = creatorId, Deadline = DateTime.UtcNow.AddDays(1) });
        _db.TaskDeliveryDetails.Add(new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            RecipientName = "Client",
            RecipientContact = "09170001111",
            DeliveryAddress = "Manila",
            DmsWaybillNo = "WB-DELIV-SYNC-01",
            DmsStatus = "Delivered",
            CourierEmployeeId = "DRV-300",
            CourierFullName = "Jose Rizal"
        });
        _db.TaskAttachments.Add(new TaskAttachment
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            FileName = "pod_WB-DELIV-SYNC-01.png",
            FilePath = "data:image/png;base64,iVBORw0KGgo=",
            FileSize = 16,
            Description = "Proof of Delivery (POD) from DMS",
            UploadedById = creatorId,
            CreatedAt = DateTime.UtcNow
        });
        await _db.SaveChangesAsync();

        var service = CreateService();
        var syncRes = await service.SyncDeliveryStatusForTaskAsync(taskId);
        Assert.True(syncRes.IsSuccess);
        Assert.Equal("Jose Rizal", syncRes.Data!.CourierFullName);
        Assert.Equal("pod_WB-DELIV-SYNC-01.png", syncRes.Data.PodFileName);
        Assert.False(string.IsNullOrEmpty(syncRes.Data.PodUrl));
    }

    [Fact]
    public async Task GetAllDeliveries_ReturnsCourierAndPodMetadata_WithoutLoadingFilePath()
    {
        var creatorId = Guid.NewGuid();
        _db.Users.Add(new User
        {
            Id = creatorId,
            Email = "coord3@stars.local",
            FirstName = "Coord",
            LastName = "Three",
            EmployeeNumber = "COORD-03",
            Role = UserRole.Coordinator,
            IsActive = true
        });

        var taskId = Guid.NewGuid();
        _db.Tasks.Add(new Models.Task { Id = taskId, Title = "List Projection Task", CreatedById = creatorId, Deadline = DateTime.UtcNow.AddDays(1) });
        _db.TaskDeliveryDetails.Add(new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            RecipientName = "Client",
            RecipientContact = "09170001111",
            DeliveryAddress = "Manila",
            DmsWaybillNo = "WB-LIST-PROJ-01",
            DmsStatus = "Delivered",
            CourierEmployeeId = "DRV-400",
            CourierFullName = "Andres Bonifacio"
        });
        _db.TaskAttachments.Add(new TaskAttachment
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            FileName = "pod_list_proj.jpg",
            FilePath = "data:image/jpeg;base64," + new string('X', 2000),
            FileSize = 2000,
            Description = "Proof of Delivery (POD) from DMS",
            UploadedById = creatorId,
            CreatedAt = DateTime.UtcNow
        });
        await _db.SaveChangesAsync();

        var service = CreateService();
        var listRes = await service.GetAllDeliveriesAsync();
        Assert.True(listRes.IsSuccess);
        var item = Assert.Single(listRes.Data!, d => d.DmsWaybillNo == "WB-LIST-PROJ-01");
        Assert.Equal("Andres Bonifacio", item.CourierFullName);
        Assert.Equal("pod_list_proj.jpg", item.PodFileName);
        Assert.Equal("Andres Bonifacio", item.PodUploadedBy);
        Assert.False(string.IsNullOrEmpty(item.PodUrl));
    }

    [Fact]
    public async Task GetTaskPod_ReturnsCourierAsUploadedByName_AndEnforcesRbac()
    {
        var coordId = Guid.NewGuid();
        var otherEmpId = Guid.NewGuid();
        _db.Users.AddRange(
            new User { Id = coordId, Email = "coord4@stars.local", FirstName = "Coordinator", LastName = "Creator", EmployeeNumber = "COORD-04", Role = UserRole.Coordinator, IsActive = true },
            new User { Id = otherEmpId, Email = "other@stars.local", FirstName = "Other", LastName = "Employee", EmployeeNumber = "EMP-999", Role = UserRole.Courier, IsActive = true }
        );

        var taskId = Guid.NewGuid();
        _db.Tasks.Add(new Models.Task { Id = taskId, Title = "POD RBAC Task", CreatedById = coordId, Deadline = DateTime.UtcNow.AddDays(1) });
        _db.TaskDeliveryDetails.Add(new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            RecipientName = "Client",
            RecipientContact = "09170001111",
            DeliveryAddress = "Manila",
            DmsWaybillNo = "WB-POD-RBAC-01",
            DmsStatus = "Delivered",
            CourierEmployeeId = "DRV-600",
            CourierFullName = "Apolinario Mabini"
        });
        _db.TaskAttachments.Add(new TaskAttachment
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            FileName = "pod_rbac.png",
            FilePath = "data:image/png;base64,iVBORw0KGgo=",
            FileSize = 16,
            Description = "Proof of Delivery (POD) from DMS",
            UploadedById = coordId,
            CreatedAt = DateTime.UtcNow
        });
        await _db.SaveChangesAsync();

        var service = CreateService();

        // Unauthorized employee should be forbidden
        var denied = await service.GetTaskPodAsync(taskId, otherEmpId, UserRole.Courier);
        Assert.False(denied.IsSuccess);
        Assert.Contains("Access denied", denied.Message ?? string.Empty, StringComparison.OrdinalIgnoreCase);

        // Coordinator should succeed and see the courier's name as UploadedByName (not Coordinator Creator)
        var allowed = await service.GetTaskPodAsync(taskId, coordId, UserRole.Coordinator);
        Assert.True(allowed.IsSuccess);
        Assert.Equal("Apolinario Mabini", allowed.Data!.UploadedByName);
    }

    [Fact]
    public async Task SyncDeliveryStatusForTaskAsync_UnapprovedPreDeliveryTask_On404_DoesNotPostAndPreservesWaybill()
    {
        var taskId = Guid.NewGuid();
        var userId = Guid.NewGuid();
        _db.Users.Add(new User
        {
            Id = userId,
            Email = "coord-sync@test.local",
            FirstName = "Coord",
            LastName = "Sync",
            PasswordHash = "hash",
            Role = UserRole.Coordinator,
            IsActive = true
        });
        _db.Tasks.Add(new Backend.Models.Task
        {
            Id = taskId,
            Title = "[Pre-Delivery] PN-2026-500101",
            Description = "Pre-delivery task",
            Status = Backend.Models.Enums.TaskStatus.InProgress,
            IsApproved = false,
            CreatedById = userId,
            CreatedAt = DateTime.UtcNow
        });
        _db.TaskDeliveryDetails.Add(new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            RecipientName = "Client X",
            RecipientContact = "09170001111",
            DeliveryAddress = "Manila",
            DmsWaybillNo = "PN-2026-500101",
            DmsStatus = "Pending Approval",
            SyncStatus = "Pending"
        });
        await _db.SaveChangesAsync();

        var methodsCalled = new List<HttpMethod>();
        var handlerMock = new Mock<HttpMessageHandler>();
        handlerMock.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.IsAny<HttpRequestMessage>(),
                ItExpr.IsAny<CancellationToken>())
            .Callback<HttpRequestMessage, CancellationToken>((req, _) => methodsCalled.Add(req.Method))
            .ReturnsAsync(new HttpResponseMessage(HttpStatusCode.NotFound));

        var service = CreateService(new HttpClient(handlerMock.Object));
        var result = await service.SyncDeliveryStatusForTaskAsync(taskId);

        Assert.True(result.IsSuccess);
        Assert.Equal("PN-2026-500101", result.Data!.DmsWaybillNo);
        Assert.DoesNotContain(HttpMethod.Post, methodsCalled);
    }

    [Fact]
    public async Task CreateDeliveryOrderForTaskAsync_RecoversWaybillFromTitle_SendsExistingWaybillNoAndPreservesWaybill()
    {
        var taskId = Guid.NewGuid();
        var userId = Guid.NewGuid();
        _db.Users.Add(new User
        {
            Id = userId,
            Email = "coord-create@test.local",
            FirstName = "Coord",
            LastName = "Create",
            PasswordHash = "hash",
            Role = UserRole.Coordinator,
            IsActive = true
        });
        _db.Tasks.Add(new Backend.Models.Task
        {
            Id = taskId,
            Title = "[Pre-Delivery] PN-2026-600202",
            Description = "Pre-delivery task",
            Status = Backend.Models.Enums.TaskStatus.Completed,
            IsApproved = true,
            CreatedById = userId,
            CreatedAt = DateTime.UtcNow
        });
        _db.TaskDeliveryDetails.Add(new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            RecipientName = "Client Y",
            RecipientContact = "09172223333",
            DeliveryAddress = "Makati",
            DmsOrderId = null,
            DmsWaybillNo = null,
            DmsStatus = "Pending Approval",
            SyncStatus = "Pending"
        });
        await _db.SaveChangesAsync();

        string? capturedBody = null;
        var handlerMock = new Mock<HttpMessageHandler>();
        handlerMock.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.IsAny<HttpRequestMessage>(),
                ItExpr.IsAny<CancellationToken>())
            .Callback<HttpRequestMessage, CancellationToken>(async (req, ct) =>
            {
                if (req.Content != null)
                    capturedBody = await req.Content.ReadAsStringAsync(ct);
            })
            .ReturnsAsync(new HttpResponseMessage(HttpStatusCode.Created)
            {
                Content = JsonContent.Create(new
                {
                    orderId = 777,
                    waybillNo = "PN-2026-600202",
                    status = "Pending"
                })
            });

        var service = CreateService(new HttpClient(handlerMock.Object));
        var result = await service.CreateDeliveryOrderForTaskAsync(taskId, userId);

        Assert.True(result.IsSuccess);
        Assert.NotNull(capturedBody);
        Assert.Contains("PN-2026-600202", capturedBody);
        Assert.Contains("existingWaybillNo", capturedBody);
        var updatedDetail = await _db.TaskDeliveryDetails.FirstAsync(d => d.TaskId == taskId);
        Assert.Equal("PN-2026-600202", updatedDetail.DmsWaybillNo);
        Assert.Equal(777, updatedDetail.DmsOrderId);
    }

    [Fact]
    public async Task TaskWorkflowService_UpdateStatusCompleted_TriggersDmsSyncForDeliveryTask_AndReviewTaskSkipsNonDeliveryTask()
    {
        var userId = Guid.NewGuid();
        _db.Users.Add(new User
        {
            Id = userId,
            Email = "wf@test.local",
            FirstName = "Workflow",
            LastName = "Coord",
            PasswordHash = "hash",
            Role = UserRole.Coordinator,
            IsActive = true
        });

        var deliveryTaskId = Guid.NewGuid();
        _db.Tasks.Add(new Backend.Models.Task
        {
            Id = deliveryTaskId,
            Title = "[Pre-Delivery] PN-2026-700303",
            Description = "Delivery task",
            Status = Backend.Models.Enums.TaskStatus.InProgress,
            CreatedById = userId,
            CreatedAt = DateTime.UtcNow
        });
        _db.TaskDeliveryDetails.Add(new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = deliveryTaskId,
            RecipientName = "Client Z",
            RecipientContact = "09174445555",
            DeliveryAddress = "Taguig",
            DmsWaybillNo = "PN-2026-700303"
        });

        var nonDeliveryTaskId = Guid.NewGuid();
        _db.Tasks.Add(new Backend.Models.Task
        {
            Id = nonDeliveryTaskId,
            Title = "Internal Inventory Audit",
            Description = "Non-delivery task",
            Status = Backend.Models.Enums.TaskStatus.Completed,
            CreatedById = userId,
            CreatedAt = DateTime.UtcNow
        });
        await _db.SaveChangesAsync();

        var mockDms = new Mock<IDmsIntegrationService>();
        mockDms.SetupGet(s => s.IsConfigured).Returns(true);
        mockDms.Setup(s => s.CreateDeliveryOrderForTaskAsync(It.IsAny<Guid>(), It.IsAny<Guid>(), It.IsAny<bool>()))
            .ReturnsAsync(ApiResponseDTO<TaskDeliveryDetailResponseDTO>.Success(new TaskDeliveryDetailResponseDTO()));

        var mockSp = new Mock<IServiceProvider>();
        mockSp.Setup(sp => sp.GetService(typeof(IDmsIntegrationService))).Returns(mockDms.Object);

        var workflow = new TaskWorkflowService(
            _db,
            _mockNotification.Object,
            _mockAudit.Object,
            mockSp.Object,
            new Mock<ILogger<TaskWorkflowService>>().Object);

        await workflow.UpdateStatusAsync(deliveryTaskId, new TaskStatusUpdateDTO
        {
            NewStatus = Backend.Models.Enums.TaskStatus.Completed
        }, userId);

        mockDms.Verify(s => s.CreateDeliveryOrderForTaskAsync(deliveryTaskId, userId, false), Times.Once);

        await workflow.ReviewTaskAsync(nonDeliveryTaskId, new ReviewTaskDTO
        {
            IsApproved = true
        }, userId);

        mockDms.Verify(s => s.CreateDeliveryOrderForTaskAsync(nonDeliveryTaskId, It.IsAny<Guid>(), It.IsAny<bool>()), Times.Never);
    }

    [Fact]
    public async Task SyncDeliveryStatusForTaskAsync_ConcurrentCalls_CoalesceIntoSingleOutboundGet()
    {
        var taskId = Guid.NewGuid();
        _db.Tasks.Add(new Models.Task
        {
            Id = taskId,
            Title = "Coalesce Task",
            Deadline = DateTime.UtcNow.AddDays(1)
        });
        _db.TaskDeliveryDetails.Add(new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            DmsOrderId = 7001,
            DmsWaybillNo = "PN-2026-7001",
            DmsStatus = "Out for Delivery",
            SyncStatus = "Synced",
            RecipientName = "Coalesce User",
            RecipientContact = "09170007001",
            DeliveryAddress = "Makati"
        });
        await _db.SaveChangesAsync();

        var getCount = 0;
        var tcs = new TaskCompletionSource<HttpResponseMessage>(TaskCreationOptions.RunContinuationsAsynchronously);
        var mockHandler = new Mock<HttpMessageHandler>();
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.Is<HttpRequestMessage>(req => req.Method == HttpMethod.Get && req.RequestUri!.ToString().Contains($"/api/integration/stars/delivery-orders/{taskId}")),
                ItExpr.IsAny<CancellationToken>())
            .Returns(() =>
            {
                Interlocked.Increment(ref getCount);
                return tcs.Task;
            });

        var service = CreateService(new HttpClient(mockHandler.Object));

        var callers = Enumerable.Range(0, 5)
            .Select(_ => service.SyncDeliveryStatusForTaskAsync(taskId))
            .ToArray();

        await Task.Delay(50);
        tcs.SetResult(new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(
                "{\"orderId\":7001,\"waybillNo\":\"PN-2026-7001\",\"status\":\"Out for Delivery\",\"hasPod\":false,\"hasPot\":false}",
                System.Text.Encoding.UTF8,
                "application/json")
        });

        var results = await Task.WhenAll(callers);
        Assert.All(results, r => Assert.True(r.IsSuccess));
        Assert.Equal(1, getCount);
    }

    [Fact]
    public async Task SyncDeliveryStatusForTaskAsync_TransientTimeoutOnSyncedOrder_PreservesSyncedStatus()
    {
        var taskId = Guid.NewGuid();
        _db.Tasks.Add(new Models.Task
        {
            Id = taskId,
            Title = "Timeout Preserve Task",
            Deadline = DateTime.UtcNow.AddDays(1)
        });
        _db.TaskDeliveryDetails.Add(new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            DmsOrderId = 7002,
            DmsWaybillNo = "PN-2026-7002",
            DmsStatus = "Out for Delivery",
            SyncStatus = "Synced",
            RecipientName = "Timeout User",
            RecipientContact = "09170007002",
            DeliveryAddress = "Taguig"
        });
        await _db.SaveChangesAsync();

        var mockHandler = new Mock<HttpMessageHandler>();
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.IsAny<HttpRequestMessage>(),
                ItExpr.IsAny<CancellationToken>())
            .ThrowsAsync(new TaskCanceledException("Simulated DMS timeout"));

        var service = CreateService(new HttpClient(mockHandler.Object));
        var result = await service.SyncDeliveryStatusForTaskAsync(taskId);

        Assert.False(result.IsSuccess);
        var detail = await _db.TaskDeliveryDetails.FirstAsync(d => d.TaskId == taskId);
        Assert.Equal("Synced", detail.SyncStatus);
    }

    [Fact]
    public async Task TriggerDispatch_PassesForceApprovedTrue()
    {
        var taskId = Guid.NewGuid();
        _db.Tasks.Add(new Models.Task
        {
            Id = taskId,
            Title = "Dispatch Task",
            Deadline = DateTime.UtcNow.AddDays(1)
        });
        await _db.SaveChangesAsync();

        var mockDms = new Mock<IDmsIntegrationService>();
        mockDms.Setup(s => s.CreateDeliveryOrderForTaskAsync(taskId, It.IsAny<Guid?>(), true))
            .ReturnsAsync(ApiResponseDTO<TaskDeliveryDetailResponseDTO>.Success(
                new TaskDeliveryDetailResponseDTO { TaskId = taskId, DmsWaybillNo = "PN-2026-7003" }));

        var controller = new Backend.Controllers.DmsIntegrationController(
            mockDms.Object,
            _db,
            Options.Create(new Backend.Modules.DmsIntegration.DmsIntegrationSettings { InboundApiKey = "test-key" }),
            new Mock<ILogger<Backend.Controllers.DmsIntegrationController>>().Object)
        {
            ControllerContext = new Microsoft.AspNetCore.Mvc.ControllerContext
            {
                HttpContext = new Microsoft.AspNetCore.Http.DefaultHttpContext()
            }
        };
        controller.Request.Headers["X-API-Key"] = "test-key";

        var actionResult = await controller.TriggerDispatch(null);
        Assert.NotNull(actionResult);
        mockDms.Verify(s => s.CreateDeliveryOrderForTaskAsync(taskId, It.IsAny<Guid?>(), true), Times.Once);
    }

    [Fact]
    public async Task GetPendingOrdersAsync_SameDayOrders_PreservesTimeOfDayAndRanksLatestFirst()
    {
        var pendingOrdersJson = @"[
            {
                ""orderId"": 201,
                ""waybillNo"": ""WB-201"",
                ""orderDate"": ""2026-12-01T08:15:30Z"",
                ""status"": ""Pending""
            },
            {
                ""orderId"": 202,
                ""waybillNo"": ""WB-202"",
                ""orderDate"": ""2026-12-01T14:45:12Z"",
                ""status"": ""Pending""
            }
        ]";

        var mockHandler = new Mock<HttpMessageHandler>();
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.Is<HttpRequestMessage>(req => req.RequestUri!.ToString().Contains("/api/integration/stars/pending-orders")),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(new HttpResponseMessage
            {
                StatusCode = HttpStatusCode.OK,
                Content = new StringContent(pendingOrdersJson, System.Text.Encoding.UTF8, "application/json")
            });

        var service = CreateService(new HttpClient(mockHandler.Object));
        var result = await service.GetPendingOrdersAsync();

        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data);
        Assert.Equal(2, result.Data.Count);
        Assert.Equal(202, result.Data[0].OrderId);
        Assert.Equal(new DateTime(2026, 12, 1, 14, 45, 12, DateTimeKind.Utc), result.Data[0].OrderDate);
        Assert.Equal(201, result.Data[1].OrderId);
        Assert.Equal(new DateTime(2026, 12, 1, 8, 15, 30, DateTimeKind.Utc), result.Data[1].OrderDate);
    }

    [Fact]
    public async Task GetPendingOrdersAsync_HighestOrderIdBeatsOlderOrderWithFutureOrderDate()
    {
        var pendingOrdersJson = @"[
            {
                ""orderId"": 100,
                ""waybillNo"": ""WB-OLD-FUTURE"",
                ""orderDate"": ""2026-12-25T00:00:00Z"",
                ""status"": ""Pending""
            },
            {
                ""orderId"": 505,
                ""waybillNo"": ""WB-NEWEST"",
                ""orderDate"": ""2026-12-01T09:00:00Z"",
                ""status"": ""Pending""
            }
        ]";

        var mockHandler = new Mock<HttpMessageHandler>();
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.Is<HttpRequestMessage>(req => req.RequestUri!.ToString().Contains("/api/integration/stars/pending-orders")),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(new HttpResponseMessage
            {
                StatusCode = HttpStatusCode.OK,
                Content = new StringContent(pendingOrdersJson, System.Text.Encoding.UTF8, "application/json")
            });

        var service = CreateService(new HttpClient(mockHandler.Object));
        var result = await service.GetPendingOrdersAsync();

        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data);
        Assert.Equal(2, result.Data.Count);
        Assert.Equal(505, result.Data[0].OrderId);
        Assert.Equal(100, result.Data[1].OrderId);
    }

    [Fact]
    public async Task GetPendingOrdersAsync_CreatedAtAliases_DeserializeAndRankLatestCreatedFirst()
    {
        var pendingOrdersJson = @"[
            {
                ""orderId"": 301,
                ""waybillNo"": ""WB-301"",
                ""orderDate"": ""2026-12-10T00:00:00Z"",
                ""dateCreated"": ""2026-12-01T10:00:00Z"",
                ""status"": ""Pending""
            },
            {
                ""orderId"": 302,
                ""waybillNo"": ""WB-302"",
                ""orderDate"": ""2026-12-01T00:00:00Z"",
                ""created_at"": ""2026-12-01T15:30:00Z"",
                ""status"": ""Pending""
            },
            {
                ""orderId"": 303,
                ""waybillNo"": ""WB-303"",
                ""orderDate"": ""2026-12-01T00:00:00Z"",
                ""createdAt"": ""2026-12-01T12:00:00Z"",
                ""status"": ""Pending""
            }
        ]";

        var mockHandler = new Mock<HttpMessageHandler>();
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.Is<HttpRequestMessage>(req => req.RequestUri!.ToString().Contains("/api/integration/stars/pending-orders")),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(new HttpResponseMessage
            {
                StatusCode = HttpStatusCode.OK,
                Content = new StringContent(pendingOrdersJson, System.Text.Encoding.UTF8, "application/json")
            });

        var service = CreateService(new HttpClient(mockHandler.Object));
        var result = await service.GetPendingOrdersAsync();

        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data);
        Assert.Equal(3, result.Data.Count);
        Assert.Equal(302, result.Data[0].OrderId);
        Assert.Equal(303, result.Data[1].OrderId);
        Assert.Equal(301, result.Data[2].OrderId);
        Assert.Equal(new DateTime(2026, 12, 1, 15, 30, 0, DateTimeKind.Utc), result.Data[0].CreatedAt);
    }

    [Fact]
    public async Task GetPendingOrdersAsync_CaseInsensitiveDriverAndDuplicateEmployeeNumber_DoesNotCrash()
    {
        _db.Users.AddRange(
            new User
            {
                Id = Guid.NewGuid(),
                EmployeeNumber = "drv-dup-1",
                FirstName = "First",
                LastName = "Driver",
                Email = "first.dup@test.local",
                PasswordHash = "hash",
                IsActive = true,
                IsDeactivated = false
            },
            new User
            {
                Id = Guid.NewGuid(),
                EmployeeNumber = "DRV-DUP-1",
                FirstName = "Second",
                LastName = "Driver",
                Email = "second.dup@test.local",
                PasswordHash = "hash",
                IsActive = true,
                IsDeactivated = false
            });
        await _db.SaveChangesAsync();

        var pendingOrdersJson = @"[
            {
                ""orderId"": 401,
                ""waybillNo"": ""WB-401"",
                ""driverEmployeeId"": ""DRV-DUP-1"",
                ""orderDate"": ""2026-12-01T11:00:00Z"",
                ""status"": ""Pending""
            }
        ]";

        var mockHandler = new Mock<HttpMessageHandler>();
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.Is<HttpRequestMessage>(req => req.RequestUri!.ToString().Contains("/api/integration/stars/pending-orders")),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(new HttpResponseMessage
            {
                StatusCode = HttpStatusCode.OK,
                Content = new StringContent(pendingOrdersJson, System.Text.Encoding.UTF8, "application/json")
            });

        var service = CreateService(new HttpClient(mockHandler.Object));
        var result = await service.GetPendingOrdersAsync();

        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data);
        Assert.Single(result.Data);
        Assert.Contains("Driver", result.Data[0].DriverName);
    }

    [Fact]
    public async Task GetPendingOrdersAsync_EmptyDmsResponseAndDmsTimeout_ReturnCleanEmptyList()
    {
        var emptyHandler = new Mock<HttpMessageHandler>();
        emptyHandler.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.Is<HttpRequestMessage>(req => req.RequestUri!.ToString().Contains("/api/integration/stars/pending-orders")),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(new HttpResponseMessage
            {
                StatusCode = HttpStatusCode.OK,
                Content = new StringContent("[]", System.Text.Encoding.UTF8, "application/json")
            });

        var emptyService = CreateService(new HttpClient(emptyHandler.Object));
        var emptyResult = await emptyService.GetPendingOrdersAsync();
        Assert.True(emptyResult.IsSuccess);
        Assert.NotNull(emptyResult.Data);
        Assert.Empty(emptyResult.Data);

        var timeoutHandler = new Mock<HttpMessageHandler>();
        timeoutHandler.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.Is<HttpRequestMessage>(req => req.RequestUri!.ToString().Contains("/api/integration/stars/pending-orders")),
                ItExpr.IsAny<CancellationToken>())
            .ThrowsAsync(new TaskCanceledException("DMS timeout"));

        var timeoutService = CreateService(new HttpClient(timeoutHandler.Object));
        var timeoutResult = await timeoutService.GetPendingOrdersAsync();
        Assert.True(timeoutResult.IsSuccess);
        Assert.NotNull(timeoutResult.Data);
        Assert.Empty(timeoutResult.Data);
    }

    [Fact]
    public async Task GetPendingOrdersAsync_PerformanceBenchmark_RealisticDataset_CompletesFast()
    {
        var historicalDetails = Enumerable.Range(1, 5000).Select(i => new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = Guid.NewGuid(),
            DmsOrderId = 100000 + i,
            DmsWaybillNo = $"WB-HIST-{i}",
            DmsStatus = "Pending",
            CreatedAt = DateTime.UtcNow.AddMinutes(-i),
            UpdatedAt = DateTime.UtcNow
        }).ToList();
        _db.TaskDeliveryDetails.AddRange(historicalDetails);

        var users = Enumerable.Range(1, 500).Select(i => new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = $"DRV-{i:D4}",
            FirstName = $"Driver{i}",
            LastName = "Benchmark",
            Email = $"driver{i}@bench.local",
            PasswordHash = "hash",
            IsActive = true,
            IsDeactivated = false
        }).ToList();
        _db.Users.AddRange(users);
        await _db.SaveChangesAsync();

        var baseTime = new DateTime(2026, 12, 1, 0, 0, 0, DateTimeKind.Utc);
        var pendingOrders = Enumerable.Range(1, 100).Select(i => new
        {
            orderId = 200000 + i,
            waybillNo = $"WB-NEW-{i}",
            driverEmployeeId = $"DRV-{(i % 500) + 1:D4}",
            orderDate = baseTime.AddMinutes(i).ToString("O"),
            createdAt = baseTime.AddMinutes(i).ToString("O"),
            status = "Pending"
        });
        var pendingOrdersJson = System.Text.Json.JsonSerializer.Serialize(pendingOrders);

        var mockHandler = new Mock<HttpMessageHandler>();
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.Is<HttpRequestMessage>(req => req.RequestUri!.ToString().Contains("/api/integration/stars/pending-orders")),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(new HttpResponseMessage
            {
                StatusCode = HttpStatusCode.OK,
                Content = new StringContent(pendingOrdersJson, System.Text.Encoding.UTF8, "application/json")
            });

        var service = CreateService(new HttpClient(mockHandler.Object));
        var sw = System.Diagnostics.Stopwatch.StartNew();
        var result = await service.GetPendingOrdersAsync();
        sw.Stop();

        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data);
        Assert.Equal(100, result.Data.Count);
        Assert.Equal(200100, result.Data[0].OrderId);
        Assert.True(sw.ElapsedMilliseconds < 2000, $"Expected < 2000ms, took {sw.ElapsedMilliseconds}ms");
    }

    [Fact]
    public async Task UpsertDeliveryDetailAsync_PersistsMetadataFieldsOnCreationAndUpdate()
    {
        var taskId = Guid.NewGuid();
        var userId = Guid.NewGuid();
        _db.Tasks.Add(new Backend.Models.Task
        {
            Id = taskId,
            Title = "Metadata Upsert Task",
            Status = Backend.Models.Enums.TaskStatus.InProgress,
            CreatedAt = DateTime.UtcNow
        });
        await _db.SaveChangesAsync();

        var service = CreateService();

        var createDto = new UpsertTaskDeliveryDetailDTO
        {
            RecipientName = "Alice",
            RecipientContact = "09171112222",
            DeliveryAddress = "Makati",
            TaskType = "Pickup",
            PackageType = "Fragile Box",
            Weight = "3.5 kg",
            ItemCount = 4
        };
        var created = await service.UpsertDeliveryDetailAsync(taskId, createDto, userId);
        Assert.True(created.IsSuccess);
        Assert.Equal("Pickup", created.Data!.TaskType);
        Assert.Equal("Fragile Box", created.Data.PackageType);
        Assert.Equal("3.5 kg", created.Data.Weight);
        Assert.Equal(4, created.Data.ItemCount);

        var updateDto = new UpsertTaskDeliveryDetailDTO
        {
            RecipientName = "Alice",
            RecipientContact = "09171112222",
            DeliveryAddress = "Makati",
            TaskType = "Return",
            PackageType = "Crate",
            Weight = "10.0 kg",
            ItemCount = 7
        };
        var updated = await service.UpsertDeliveryDetailAsync(taskId, updateDto, userId);
        Assert.True(updated.IsSuccess);
        Assert.Equal("Return", updated.Data!.TaskType);
        Assert.Equal("Crate", updated.Data.PackageType);
        Assert.Equal("10.0 kg", updated.Data.Weight);
        Assert.Equal(7, updated.Data.ItemCount);
    }

    [Fact]
    public async Task CreateDeliveryOrderForTaskAsync_SendsMetadataFieldsToDms()
    {
        var taskId = Guid.NewGuid();
        var userId = Guid.NewGuid();
        _db.Users.Add(new User
        {
            Id = userId,
            EmployeeNumber = "EMP-META-1",
            FirstName = "Meta",
            LastName = "Reviewer",
            Email = "meta@test.local",
            Username = "meta_reviewer",
            PasswordHash = "hash",
            Role = UserRole.Courier
        });
        _db.Tasks.Add(new Backend.Models.Task
        {
            Id = taskId,
            Title = "Outbound Metadata Task",
            Status = Backend.Models.Enums.TaskStatus.Completed,
            IsApproved = true,
            CreatedById = userId,
            CreatedAt = DateTime.UtcNow
        });
        _db.TaskDeliveryDetails.Add(new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            RecipientName = "Bob",
            RecipientContact = "09172223333",
            DeliveryAddress = "BGC, Taguig",
            TaskType = "Pickup",
            PackageType = "Fragile Box",
            Weight = "2.5 kg",
            ItemCount = 3
        });
        await _db.SaveChangesAsync();

        string? capturedBody = null;
        var mockHandler = new Mock<HttpMessageHandler>();
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.Is<HttpRequestMessage>(req => req.Method == HttpMethod.Post && req.RequestUri!.ToString().Contains("/api/integration/stars/delivery-orders")),
                ItExpr.IsAny<CancellationToken>())
            .Callback<HttpRequestMessage, CancellationToken>(async (req, _) =>
            {
                capturedBody = await req.Content!.ReadAsStringAsync();
            })
            .ReturnsAsync(new HttpResponseMessage
            {
                StatusCode = HttpStatusCode.Created,
                Content = JsonContent.Create(new { waybillNo = "WB-META-01", orderId = 9001 })
            });

        var service = CreateService(new HttpClient(mockHandler.Object));
        var result = await service.CreateDeliveryOrderForTaskAsync(taskId, userId);

        Assert.True(result.IsSuccess, result.Message);
        Assert.NotNull(capturedBody);
        Assert.Contains("\"taskType\":\"Pickup\"", capturedBody);
        Assert.Contains("\"packageType\":\"Fragile Box\"", capturedBody);
        Assert.Contains("\"weight\":\"2.5 kg\"", capturedBody);
        Assert.Contains("\"itemCount\":3", capturedBody);
    }

    [Fact]
    public async Task SyncDeliveryStatusForTaskAsync_BackfillsMetadata_SkipsWritesOnUnchangedPoll_AndSkipsPodQueryWhenHasPodFalse()
    {
        var taskId = Guid.NewGuid();
        _db.Tasks.Add(new Backend.Models.Task
        {
            Id = taskId,
            Title = "Sync Metadata Task",
            Status = Backend.Models.Enums.TaskStatus.InProgress,
            CreatedAt = DateTime.UtcNow
        });
        _db.TaskDeliveryDetails.Add(new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            RecipientName = "Charlie",
            RecipientContact = "09173334444",
            DeliveryAddress = "Ortigas, Pasig",
            DmsWaybillNo = "WB-SYNC-META-01",
            DmsStatus = "Pending",
            SyncStatus = "Synced"
        });
        await _db.SaveChangesAsync();

        var mockHandler = new Mock<HttpMessageHandler>();
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.Is<HttpRequestMessage>(req => req.Method == HttpMethod.Get && req.RequestUri!.ToString().Contains("/api/integration/stars/delivery-orders/")),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(() => new HttpResponseMessage
            {
                StatusCode = HttpStatusCode.OK,
                Content = JsonContent.Create(new
                {
                    waybillNo = "WB-SYNC-META-01",
                    orderId = 9002,
                    status = "In Transit",
                    taskType = "Exchange",
                    packageType = "Document Pouch",
                    weight = "0.8 kg",
                    itemCount = 2,
                    hasPod = false
                })
            });

        var service = CreateService(new HttpClient(mockHandler.Object));

        // First poll: material change (status + metadata backfilled)
        var first = await service.SyncDeliveryStatusForTaskAsync(taskId);
        Assert.True(first.IsSuccess);
        Assert.Equal("Exchange", first.Data!.TaskType);
        Assert.Equal("Document Pouch", first.Data.PackageType);
        Assert.Equal("0.8 kg", first.Data.Weight);
        Assert.Equal(2, first.Data.ItemCount);
        Assert.Null(first.Data.PodUrl);

        _mockAudit.Verify(
            a => a.LogAsync(
                It.IsAny<Guid?>(),
                It.IsAny<AuditActionType>(),
                It.IsAny<string>(),
                It.IsAny<Guid?>(),
                It.IsAny<string?>(),
                It.IsAny<string>(),
                It.IsAny<string>(),
                It.IsAny<string?>(),
                It.IsAny<string?>()),
            Times.Once);

        // Second poll: identical response -> no material change -> no extra audit log write
        var second = await service.SyncDeliveryStatusForTaskAsync(taskId);
        Assert.True(second.IsSuccess);
        _mockAudit.Verify(
            a => a.LogAsync(
                It.IsAny<Guid?>(),
                It.IsAny<AuditActionType>(),
                It.IsAny<string>(),
                It.IsAny<Guid?>(),
                It.IsAny<string?>(),
                It.IsAny<string>(),
                It.IsAny<string>(),
                It.IsAny<string?>(),
                It.IsAny<string?>()),
            Times.Once);
    }

    [Fact]
    public async Task SendRedeliveryDecisionToDmsAsync_ReturnsFalseOnIgnoredStale_AndTrueOnAppliedOrDuplicate()
    {
        var nextResult = "IGNORED_STALE";

        var mockHandler = new Mock<HttpMessageHandler>();
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.Is<HttpRequestMessage>(req => req.Method == HttpMethod.Post && req.RequestUri!.ToString().Contains("/redelivery-decision")),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(() => new HttpResponseMessage
            {
                StatusCode = HttpStatusCode.OK,
                Content = JsonContent.Create(new { result = nextResult })
            });

        var service = CreateService(new HttpClient(mockHandler.Object));

        var stale = await service.SendRedeliveryDecisionToDmsAsync("WB-REDELIV-01", "APPROVE", DateTime.UtcNow, "reason", "notes");
        Assert.False(stale);

        nextResult = "APPLIED";
        var applied = await service.SendRedeliveryDecisionToDmsAsync("WB-REDELIV-01", "APPROVE", DateTime.UtcNow, "reason", "notes");
        Assert.True(applied);

        nextResult = "DUPLICATE";
        var duplicate = await service.SendRedeliveryDecisionToDmsAsync("WB-REDELIV-01", "APPROVE", DateTime.UtcNow, "reason", "notes");
        Assert.True(duplicate);
    }

    // ─── POD claim-check pull (M2M /pod), hasPod hydration and ETag caching ────────────

    private static readonly byte[] PodJpegBytes = { 0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46 };

    private static HttpResponseMessage PodBinaryResponse() => new()
    {
        StatusCode = HttpStatusCode.OK,
        Content = new ByteArrayContent(PodJpegBytes)
        {
            Headers = { ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("image/jpeg") }
        }
    };

    private static bool IsPodRequest(HttpRequestMessage req) =>
        req.Method == HttpMethod.Get && req.RequestUri!.AbsolutePath.EndsWith("/pod");

    private async Task<Guid> SeedDeliveredTaskAsync(string waybill, string dmsStatus = "Delivered")
    {
        var taskId = Guid.NewGuid();
        _db.Tasks.Add(new Backend.Models.Task
        {
            Id = taskId,
            Title = $"POD Task {waybill}",
            Status = Backend.Models.Enums.TaskStatus.InProgress,
            CreatedById = Guid.NewGuid(),
            CreatedAt = DateTime.UtcNow
        });
        _db.TaskDeliveryDetails.Add(new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            RecipientName = "Recipient",
            RecipientContact = "09170000000",
            DeliveryAddress = "Makati",
            DmsWaybillNo = waybill,
            DmsOrderId = 4242,
            DmsStatus = dmsStatus,
            DmsRawStatus = dmsStatus,
            SyncStatus = "Synced"
        });
        await _db.SaveChangesAsync();
        return taskId;
    }

    [Fact]
    public async Task GetTaskPod_PullsBinaryPodFromM2mEndpoint_AndPersistsAttachment()
    {
        var taskId = await SeedDeliveredTaskAsync("WB-POD-M2M-01");
        HttpRequestMessage? podRequest = null;

        var mockHandler = new Mock<HttpMessageHandler>();
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>("SendAsync",
                ItExpr.Is<HttpRequestMessage>(r => IsPodRequest(r)), ItExpr.IsAny<CancellationToken>())
            .Callback<HttpRequestMessage, CancellationToken>((r, _) => podRequest = r)
            .ReturnsAsync(() => PodBinaryResponse());

        var service = CreateService(new HttpClient(mockHandler.Object));
        var result = await service.GetTaskPodAsync(taskId, Guid.NewGuid(), UserRole.Manager);

        Assert.True(result.IsSuccess);
        Assert.Equal($"/api/dms-integration/tasks/{taskId}/pod/download?inline=true", result.Data!.PodUrl);

        Assert.NotNull(podRequest);
        Assert.Equal($"/api/integration/stars/delivery-orders/{taskId}/pod", podRequest!.RequestUri!.AbsolutePath);
        Assert.Contains("orderId=4242", podRequest.RequestUri.Query);
        Assert.Contains("waybillNo=WB-POD-M2M-01", podRequest.RequestUri.Query);
        Assert.Equal("test-outbound-key", podRequest.Headers.GetValues(DmsIntegrationService.ApiKeyHeaderName).Single());

        var stored = await _db.TaskAttachments.AsNoTracking().SingleAsync(a => a.TaskId == taskId);
        Assert.Equal($"data:image/jpeg;base64,{Convert.ToBase64String(PodJpegBytes)}", stored.FilePath);
        Assert.Equal("POD-WB-POD-M2M-01.jpg", stored.FileName);

        // The legacy public /track endpoint is never needed when /pod answers.
        mockHandler.Protected().Verify("SendAsync", Times.Never(),
            ItExpr.Is<HttpRequestMessage>(r => r.RequestUri!.AbsolutePath.Contains("/track")), ItExpr.IsAny<CancellationToken>());
    }

    [Fact]
    public async Task GetTaskPod_FallsBackToTrack_WhenOlderDmsHasNoPodRoute()
    {
        var taskId = await SeedDeliveredTaskAsync("WB-POD-LEGACY-01");
        var legacyPod = "data:image/png;base64,AAEC";

        var mockHandler = new Mock<HttpMessageHandler>();
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>("SendAsync",
                ItExpr.Is<HttpRequestMessage>(r => IsPodRequest(r)), ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(() => new HttpResponseMessage(HttpStatusCode.NotFound));
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>("SendAsync",
                ItExpr.Is<HttpRequestMessage>(r => r.RequestUri!.AbsolutePath.EndsWith("/api/delivery-orders/track")), ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(() => new HttpResponseMessage
            {
                StatusCode = HttpStatusCode.OK,
                Content = JsonContent.Create(new { podImage = legacyPod })
            });

        var service = CreateService(new HttpClient(mockHandler.Object));
        var result = await service.GetTaskPodAsync(taskId, Guid.NewGuid(), UserRole.Manager);

        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data!.PodUrl);
        var stored = await _db.TaskAttachments.AsNoTracking().SingleAsync(a => a.TaskId == taskId);
        Assert.Equal(legacyPod, stored.FilePath);
    }

    [Fact]
    public async Task SyncDeliveryStatus_HasPodTrueWithoutImage_HydratesPodInSameResponse_EvenWithStaleMissCache()
    {
        var taskId = await SeedDeliveredTaskAsync("WB-POD-SYNC-01", dmsStatus: "Out for Delivery");

        var mockHandler = new Mock<HttpMessageHandler>();
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>("SendAsync",
                ItExpr.Is<HttpRequestMessage>(r => r.Method == HttpMethod.Get && r.RequestUri!.AbsolutePath == $"/api/integration/stars/delivery-orders/{taskId}"),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(() => new HttpResponseMessage
            {
                StatusCode = HttpStatusCode.OK,
                Content = JsonContent.Create(new { waybillNo = "WB-POD-SYNC-01", orderId = 4242, status = "Delivered", hasPod = true })
            });
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>("SendAsync",
                ItExpr.Is<HttpRequestMessage>(r => IsPodRequest(r)), ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(() => PodBinaryResponse());

        using var cache = new Microsoft.Extensions.Caching.Memory.MemoryCache(new Microsoft.Extensions.Caching.Memory.MemoryCacheOptions());
        Microsoft.Extensions.Caching.Memory.CacheExtensions.Set(cache, $"dms_pod_miss:{taskId}", true, TimeSpan.FromMinutes(1));

        var service = CreateService(new HttpClient(mockHandler.Object), cache);
        var result = await service.SyncDeliveryStatusForTaskAsync(taskId);

        Assert.True(result.IsSuccess, result.Message);
        Assert.Equal("Delivered", result.Data!.DmsStatus);
        Assert.NotNull(result.Data.PodUrl);
        Assert.True(await _db.TaskAttachments.AnyAsync(a => a.TaskId == taskId && a.FilePath.StartsWith("data:image/jpeg;base64,")));
        Assert.False(cache.TryGetValue($"dms_pod_miss:{taskId}", out _));
    }

    [Fact]
    public async Task ProcessStatusUpdate_HasPodTrueWithoutImage_PullsPodFromM2mEndpoint()
    {
        var taskId = await SeedDeliveredTaskAsync("WB-POD-HOOK-01", dmsStatus: "Out for Delivery");

        var mockHandler = new Mock<HttpMessageHandler>();
        mockHandler.Protected()
            .Setup<Task<HttpResponseMessage>>("SendAsync",
                ItExpr.Is<HttpRequestMessage>(r => IsPodRequest(r)), ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(() => PodBinaryResponse());

        var service = CreateService(new HttpClient(mockHandler.Object));
        var result = await service.ProcessStatusUpdateAsync(new DmsStatusWebhookDTO
        {
            WaybillNo = "WB-POD-HOOK-01",
            StarsTaskId = taskId,
            Status = "Delivered",
            DmsStatus = "Delivered",
            Timestamp = DateTime.UtcNow,
            HasPod = true
        });

        Assert.True(result.IsSuccess);
        var stored = await _db.TaskAttachments.AsNoTracking().SingleAsync(a => a.TaskId == taskId);
        Assert.Equal($"data:image/jpeg;base64,{Convert.ToBase64String(PodJpegBytes)}", stored.FilePath);
    }

    [Fact]
    public async Task ProcessStatusUpdate_HasPodFalse_DoesNotCallDms()
    {
        var taskId = await SeedDeliveredTaskAsync("WB-POD-HOOK-02", dmsStatus: "Out for Delivery");
        var mockHandler = new Mock<HttpMessageHandler>();

        var service = CreateService(new HttpClient(mockHandler.Object));
        var result = await service.ProcessStatusUpdateAsync(new DmsStatusWebhookDTO
        {
            WaybillNo = "WB-POD-HOOK-02",
            StarsTaskId = taskId,
            Status = "In Transit",
            Timestamp = DateTime.UtcNow,
            HasPod = false
        });

        Assert.True(result.IsSuccess);
        mockHandler.Protected().Verify("SendAsync", Times.Never(),
            ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>());
    }

    [Fact]
    public async Task DownloadTaskPod_ReturnsStableETag_ThatChangesWhenPodIsReplaced()
    {
        var taskId = await SeedDeliveredTaskAsync("WB-POD-ETAG-01");
        var uploader = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "DRV-ETAG-01",
            FirstName = "Etag",
            LastName = "Driver",
            Email = "etag.driver@example.com",
            Role = UserRole.Courier
        };
        _db.Users.Add(uploader);
        var pod = new TaskAttachment
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            FileName = "POD-WB-POD-ETAG-01.png",
            FilePath = "data:image/png;base64,AQID",
            Description = "Proof of Delivery (POD) from DMS",
            UploadedById = uploader.Id,
            CreatedAt = DateTime.UtcNow.AddMinutes(-1)
        };
        _db.TaskAttachments.Add(pod);
        await _db.SaveChangesAsync();

        var service = CreateService();
        var first = await service.DownloadTaskPodAsync(taskId, Guid.NewGuid(), UserRole.Manager);
        var second = await service.DownloadTaskPodAsync(taskId, Guid.NewGuid(), UserRole.Manager);

        Assert.NotNull(first);
        Assert.Equal($"\"{pod.Id:N}-{pod.CreatedAt.Ticks}\"", first!.Value.ETag);
        Assert.Equal(first.Value.ETag, second!.Value.ETag);

        pod.CreatedAt = DateTime.UtcNow;
        await _db.SaveChangesAsync();
        var replaced = await service.DownloadTaskPodAsync(taskId, Guid.NewGuid(), UserRole.Manager);
        Assert.NotEqual(first.Value.ETag, replaced!.Value.ETag);
    }

    [Fact]
    public async Task DownloadTaskPodEndpoint_SendsPrivateCacheHeaders_AndReturns304OnMatchingIfNoneMatch()
    {
        var taskId = Guid.NewGuid();
        var userId = Guid.NewGuid();
        const string etag = "\"abc123-42\"";
        var bytes = new byte[] { 1, 2, 3 };

        var mockDms = new Mock<IDmsIntegrationService>();
        mockDms.Setup(s => s.DownloadTaskPodAsync(taskId, userId, UserRole.Manager))
            .ReturnsAsync((bytes, "image/png", "POD-X.png", etag));

        Backend.Controllers.DmsIntegrationController NewController(string? ifNoneMatch)
        {
            var http = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(new[]
                {
                    new Claim(ClaimTypes.NameIdentifier, userId.ToString()),
                    new Claim(ClaimTypes.Role, nameof(UserRole.Manager))
                }, "test"))
            };
            if (ifNoneMatch != null) http.Request.Headers.IfNoneMatch = ifNoneMatch;
            return new Backend.Controllers.DmsIntegrationController(
                mockDms.Object, _db, Options.Create(_settings),
                new Mock<ILogger<Backend.Controllers.DmsIntegrationController>>().Object)
            {
                ControllerContext = new ControllerContext { HttpContext = http }
            };
        }

        var fresh = NewController(null);
        var full = Assert.IsType<FileContentResult>(await fresh.DownloadTaskPod(taskId, inline: true));
        Assert.Equal(bytes, full.FileContents);
        Assert.Equal(etag, fresh.Response.Headers.ETag.ToString());
        Assert.Equal("private, max-age=300", fresh.Response.Headers.CacheControl.ToString());

        var revalidate = NewController(etag);
        var notModified = Assert.IsType<StatusCodeResult>(await revalidate.DownloadTaskPod(taskId, inline: true));
        Assert.Equal(StatusCodes.Status304NotModified, notModified.StatusCode);
        Assert.Equal(etag, revalidate.Response.Headers.ETag.ToString());

        var stale = NewController("\"something-else\"");
        Assert.IsType<FileContentResult>(await stale.DownloadTaskPod(taskId, inline: true));
    }

    // ─── Coordinator redelivery decision: server-side state-machine guard ──────────────

    private async Task<(Guid TaskId, Mock<HttpMessageHandler> Handler)> SeedFollowUpAsync(
        string waybill,
        Backend.Models.Enums.TaskStatus status = Backend.Models.Enums.TaskStatus.NotStarted,
        string dmsStatus = "Failed",
        params (string Content, DateTime At)[] comments)
    {
        var taskId = Guid.NewGuid();
        var creatorId = Guid.NewGuid();
        _db.Tasks.Add(new Backend.Models.Task
        {
            Id = taskId,
            Title = $"Delivery Follow-up - {waybill}",
            Status = status,
            CreatedById = creatorId,
            CreatedAt = DateTime.UtcNow.AddHours(-1)
        });
        _db.TaskDeliveryDetails.Add(new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            RecipientName = "Recipient",
            RecipientContact = "09170000000",
            DeliveryAddress = "Pasig",
            DmsWaybillNo = waybill,
            DmsStatus = dmsStatus,
            DmsRawStatus = "Recipient Unavailable",
            SyncStatus = "Synced",
            CreatedAt = DateTime.UtcNow.AddHours(-1)
        });
        foreach (var (content, at) in comments)
        {
            _db.TaskComments.Add(new TaskComment
            {
                Id = Guid.NewGuid(),
                TaskId = taskId,
                AuthorId = creatorId,
                Content = content,
                CreatedAt = at
            });
        }
        await _db.SaveChangesAsync();

        var handler = new Mock<HttpMessageHandler>();
        handler.Protected()
            .Setup<Task<HttpResponseMessage>>("SendAsync",
                ItExpr.Is<HttpRequestMessage>(r => r.Method == HttpMethod.Post && r.RequestUri!.ToString().Contains("/redelivery-decision")),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(() => new HttpResponseMessage
            {
                StatusCode = HttpStatusCode.OK,
                Content = JsonContent.Create(new { result = "APPLIED" })
            });
        return (taskId, handler);
    }

    private static StarsRedeliveryDecisionDTO ApproveDecision(string waybill) => new()
    {
        WaybillNo = waybill,
        Decision = "Approved",
        RedeliveryDate = DateTime.UtcNow.AddDays(3),
        Approver = "Coordinator QA"
    };

    private void VerifyNoDecisionSentToDms(Mock<HttpMessageHandler> handler) =>
        handler.Protected().Verify("SendAsync", Times.Never(),
            ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>());

    [Fact]
    public async Task CoordinatorDecision_RejectedWhenDmsSentNoRedeliveryRequest()
    {
        var (taskId, handler) = await SeedFollowUpAsync("WB-FU-NOREQ",
            comments: ("[Failure Follow-up Logged] Type: Failed Delivery | Attempt #1", DateTime.UtcNow.AddMinutes(-30)));
        var service = CreateService(new HttpClient(handler.Object));

        var result = await service.ProcessCoordinatorDecisionAsync(ApproveDecision("WB-FU-NOREQ"));

        Assert.False(result.IsSuccess);
        Assert.Equal(DmsIntegrationService.NoPendingRedeliveryRequestMessage, result.Message);
        Assert.False(await _db.TaskComments.AnyAsync(c => c.TaskId == taskId && c.Content.StartsWith("[Coordinator Decision:")));
        VerifyNoDecisionSentToDms(handler);
    }

    [Fact]
    public async Task CoordinatorDecision_RejectedWhenNoStarsTaskExistsForWaybill()
    {
        var handler = new Mock<HttpMessageHandler>();
        var service = CreateService(new HttpClient(handler.Object));

        var result = await service.ProcessCoordinatorDecisionAsync(ApproveDecision("WB-FU-UNKNOWN"));

        Assert.False(result.IsSuccess);
        Assert.Equal(DmsIntegrationService.NoPendingRedeliveryRequestMessage, result.Message);
        VerifyNoDecisionSentToDms(handler);
    }

    [Theory]
    [InlineData(Backend.Models.Enums.TaskStatus.Cancelled, "Failed")]
    [InlineData(Backend.Models.Enums.TaskStatus.Completed, "Failed")]
    [InlineData(Backend.Models.Enums.TaskStatus.NotStarted, "Cancelled")]
    [InlineData(Backend.Models.Enums.TaskStatus.NotStarted, "Returned")]
    [InlineData(Backend.Models.Enums.TaskStatus.InProgress, "Delivered")]
    public async Task CoordinatorDecision_RejectedOnCancelledOrClosedFollowUp_EvenWithPriorRequest(
        Backend.Models.Enums.TaskStatus taskStatus, string dmsStatus)
    {
        var waybill = $"WB-FU-CLOSED-{taskStatus}-{dmsStatus}";
        var (_, handler) = await SeedFollowUpAsync(waybill, taskStatus, dmsStatus,
            ("[Recipient Redelivery Request Received] Requested Date: 2026-12-20.", DateTime.UtcNow.AddMinutes(-10)));
        var service = CreateService(new HttpClient(handler.Object));

        var result = await service.ProcessCoordinatorDecisionAsync(ApproveDecision(waybill));

        Assert.False(result.IsSuccess);
        Assert.StartsWith("Cannot submit redelivery decision", result.Message);
        VerifyNoDecisionSentToDms(handler);
    }

    [Fact]
    public async Task CoordinatorDecision_RejectedWhenOrderCancelledCommentExists()
    {
        var (_, handler) = await SeedFollowUpAsync("WB-FU-CANCELCOMMENT", comments: new[]
        {
            ("[Recipient Redelivery Request Received]", DateTime.UtcNow.AddMinutes(-10)),
            ("[Order Cancelled in DMS] Waybill: WB-FU-CANCELCOMMENT | Reason: Customer request", DateTime.UtcNow.AddMinutes(-5))
        });
        var service = CreateService(new HttpClient(handler.Object));

        var result = await service.ProcessCoordinatorDecisionAsync(ApproveDecision("WB-FU-CANCELCOMMENT"));

        Assert.False(result.IsSuccess);
        Assert.Contains("cancelled", result.Message, StringComparison.OrdinalIgnoreCase);
        VerifyNoDecisionSentToDms(handler);
    }

    [Fact]
    public async Task CoordinatorDecision_AcceptedAfterRequest_RejectsDuplicate_AndAcceptsAgainAfterSecondRequest()
    {
        const string waybill = "WB-FU-CYCLE";
        var (taskId, handler) = await SeedFollowUpAsync(waybill, comments: new[]
        {
            ("[Failure Follow-up Logged] Type: Failed Delivery | Attempt #1", DateTime.UtcNow.AddMinutes(-30)),
            ("[Recipient Redelivery Request Received] Requested Date: 2026-12-20.", DateTime.UtcNow.AddMinutes(-20))
        });
        var service = CreateService(new HttpClient(handler.Object));

        // 1. A pending DMS request -> the decision goes through and reaches DMS.
        var first = await service.ProcessCoordinatorDecisionAsync(ApproveDecision(waybill));
        Assert.True(first.IsSuccess, first.Message);
        Assert.True(first.Data!.DmsNotified);

        // 2. Same request already answered -> refused.
        var duplicate = await service.ProcessCoordinatorDecisionAsync(ApproveDecision(waybill));
        Assert.False(duplicate.IsSuccess);
        Assert.Equal(DmsIntegrationService.NoPendingRedeliveryRequestMessage, duplicate.Message);

        // 3. Attempt #2 fails and DMS sends a new request -> a decision is accepted again.
        var detail = await _db.TaskDeliveryDetails.SingleAsync(d => d.TaskId == taskId);
        detail.DmsStatus = "Failed";
        _db.TaskComments.Add(new TaskComment
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            AuthorId = Guid.NewGuid(),
            Content = "[Recipient Redelivery Request Received] Requested Date: 2026-12-22.",
            CreatedAt = DateTime.UtcNow.AddSeconds(5)
        });
        await _db.SaveChangesAsync();

        var second = await service.ProcessCoordinatorDecisionAsync(new StarsRedeliveryDecisionDTO
        {
            WaybillNo = waybill,
            Decision = "Return to Sender",
            Approver = "Coordinator QA"
        });
        Assert.True(second.IsSuccess, second.Message);
        Assert.Equal(2, await _db.TaskComments.CountAsync(c => c.TaskId == taskId && c.Content.StartsWith("[Coordinator Decision:")));
        handler.Protected().Verify("SendAsync", Times.Exactly(2),
            ItExpr.Is<HttpRequestMessage>(r => r.RequestUri!.ToString().Contains("/redelivery-decision")), ItExpr.IsAny<CancellationToken>());
    }

    // ─── Integration 4: single-task lifecycle on the reused Pre-Delivery task ──────────

    private async Task<(Guid TaskId, Mock<HttpMessageHandler> Handler)> SeedPreDeliveryTaskAsync(
        string waybill,
        Guid assigneeId,
        Backend.Models.Enums.TaskStatus status = Backend.Models.Enums.TaskStatus.InProgress,
        string dmsStatus = "In Transit",
        DateTime? deadline = null)
    {
        var taskId = Guid.NewGuid();
        _db.Tasks.Add(new Backend.Models.Task
        {
            Id = taskId,
            TaskNumber = $"TSK-{waybill}",
            Title = $"[Pre-Delivery] {waybill}",
            Status = status,
            CreatedById = assigneeId,
            Deadline = deadline ?? DateTime.UtcNow.AddHours(4),
            CreatedAt = DateTime.UtcNow.AddHours(-5)
        });
        _db.TaskAssignments.Add(new TaskAssignment
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            AssignedUserId = assigneeId,
            AssignedAt = DateTime.UtcNow.AddHours(-5)
        });
        _db.TaskDeliveryDetails.Add(new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            RecipientName = "Recipient",
            RecipientContact = "09170000000",
            DeliveryAddress = "Pasig",
            DmsWaybillNo = waybill,
            DmsStatus = dmsStatus,
            SyncStatus = "Synced",
            CreatedAt = DateTime.UtcNow.AddHours(-5)
        });
        await _db.SaveChangesAsync();

        var handler = new Mock<HttpMessageHandler>();
        handler.Protected()
            .Setup<Task<HttpResponseMessage>>("SendAsync",
                ItExpr.Is<HttpRequestMessage>(r => r.Method == HttpMethod.Post && r.RequestUri!.ToString().Contains("/redelivery-decision")),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(() => new HttpResponseMessage
            {
                StatusCode = HttpStatusCode.OK,
                Content = JsonContent.Create(new { result = "APPLIED" })
            });
        return (taskId, handler);
    }

    private static DmsFailureFollowUpDTO FailureDto(string waybill, Guid taskId, int attempt) => new()
    {
        WaybillNo = waybill,
        StarsTaskId = taskId,
        FailureType = "Failed Delivery",
        FailureReason = $"Recipient unavailable #{attempt}",
        AttemptCount = attempt
    };

    [Fact]
    public async Task Integ4_FullLifecycle_StaysOnSinglePreDeliveryTask()
    {
        const string waybill = "WB-LIFE-001";
        var coordId = Guid.NewGuid();
        var (taskId, handler) = await SeedPreDeliveryTaskAsync(waybill, coordId);
        var service = CreateService(new HttpClient(handler.Object));

        // Failure #1 -> reused in place
        var failure = await service.ProcessFailureFollowUpAsync(FailureDto(waybill, taskId, 1));
        Assert.Equal(taskId, failure.Data!.FollowUpTaskId);

        // Recipient request -> logged on the same task
        var request = await service.ProcessRecipientRedeliveryRequestAsync(new StarsRedeliveryRequestDTO
        {
            WaybillNo = waybill,
            RequestedDate = DateTime.UtcNow.AddDays(3)
        });
        Assert.Equal(taskId, request.Data!.FollowUpTaskId);

        // Coordinator approves with a future date (explicit task id)
        var redeliveryDate = DateTime.UtcNow.AddDays(5);
        var decision = await service.ProcessCoordinatorDecisionAsync(new StarsRedeliveryDecisionDTO
        {
            WaybillNo = waybill,
            TaskId = taskId,
            Decision = "Approved",
            RedeliveryDate = redeliveryDate,
            Approver = "Coordinator QA"
        });
        Assert.True(decision.IsSuccess, decision.Message);
        Assert.Equal(taskId, decision.Data!.TaskId);
        Assert.Equal("Pending", decision.Data.UpdatedDmsStatus);
        Assert.NotNull(decision.Data.RevisedDeadline);

        var afterApproval = await _db.Tasks.AsNoTracking().SingleAsync(t => t.Id == taskId);
        var detail = await _db.TaskDeliveryDetails.AsNoTracking().SingleAsync(d => d.TaskId == taskId);
        Assert.Equal(Backend.Models.Enums.TaskStatus.InProgress, afterApproval.Status);
        Assert.Equal("Pending", detail.DmsStatus);
        Assert.Null(detail.DmsFailureReason);
        Assert.True(afterApproval.RevisedDeadline!.Value.Date >= redeliveryDate.Date);

        // DMS pushes In Transit -> Delivered on the SAME task
        await service.ProcessStatusUpdateAsync(new DmsStatusWebhookDTO
        {
            WaybillNo = waybill, StarsTaskId = taskId, DmsStatus = "In Transit", Status = "In Transit", Timestamp = DateTime.UtcNow
        });
        await service.ProcessStatusUpdateAsync(new DmsStatusWebhookDTO
        {
            WaybillNo = waybill, StarsTaskId = taskId, DmsStatus = "Delivered", Status = "Delivered", Timestamp = DateTime.UtcNow
        });

        var delivered = await _db.Tasks.AsNoTracking().SingleAsync(t => t.Id == taskId);
        Assert.Equal(Backend.Models.Enums.TaskStatus.Completed, delivered.Status);
        Assert.Equal(1, await _db.Tasks.CountAsync());
        Assert.Equal(1, await _db.TaskDeliveryDetails.CountAsync());
    }

    [Fact]
    public async Task Integ4_SecondFailure_AppendsUpdate_EscalatesPriority_AndKeepsSingleTask()
    {
        const string waybill = "WB-LIFE-002";
        var (taskId, handler) = await SeedPreDeliveryTaskAsync(waybill, Guid.NewGuid());
        var service = CreateService(new HttpClient(handler.Object));

        var first = await service.ProcessFailureFollowUpAsync(FailureDto(waybill, taskId, 1));
        var second = await service.ProcessFailureFollowUpAsync(FailureDto(waybill, taskId, 2));

        Assert.Equal("UpdatedExistingTask", first.Data!.ActionTaken);
        Assert.Equal("AddedRemark", second.Data!.ActionTaken);
        Assert.Equal(1, await _db.Tasks.CountAsync());
        Assert.Equal(PriorityLevel.Urgent, (await _db.Tasks.AsNoTracking().SingleAsync()).PriorityLevel);
        var comments = await _db.TaskComments.Where(c => c.TaskId == taskId).ToListAsync();
        Assert.Single(comments, c => c.Content.StartsWith("[Failure Follow-up Logged]"));
        Assert.Single(comments, c => c.Content.StartsWith("[Failure Follow-up Update]") && c.Content.Contains("Attempt #2"));
    }

    [Fact]
    public async Task Integ4_ThirdFailure_ReturnsToSender_OnSamePreDeliveryTask()
    {
        const string waybill = "WB-LIFE-003";
        var (taskId, handler) = await SeedPreDeliveryTaskAsync(waybill, Guid.NewGuid());
        var service = CreateService(new HttpClient(handler.Object));

        var result = await service.ProcessFailureFollowUpAsync(FailureDto(waybill, taskId, 3));

        Assert.Equal("ReturnToSender", result.Data!.ActionTaken);
        Assert.Equal(taskId, result.Data.FollowUpTaskId);
        Assert.Equal(1, await _db.Tasks.CountAsync());
        Assert.Equal(Backend.Models.Enums.TaskStatus.Completed, (await _db.Tasks.AsNoTracking().SingleAsync()).Status);
        Assert.Equal("Returned", (await _db.TaskDeliveryDetails.AsNoTracking().SingleAsync()).DmsStatus);
        Assert.Contains(await _db.TaskComments.ToListAsync(), c => c.Content.StartsWith("[Return to Sender]"));
        handler.Protected().Verify("SendAsync", Times.Once(),
            ItExpr.Is<HttpRequestMessage>(r => r.RequestUri!.ToString().Contains("/redelivery-decision")), ItExpr.IsAny<CancellationToken>());
    }

    [Fact]
    public async Task Integ4_RedeliveryRequest_ReopensCompletedFailedPreDeliveryTask()
    {
        const string waybill = "WB-LIFE-004";
        var (taskId, handler) = await SeedPreDeliveryTaskAsync(waybill, Guid.NewGuid(),
            Backend.Models.Enums.TaskStatus.Completed, "Failed");
        var service = CreateService(new HttpClient(handler.Object));

        var result = await service.ProcessRecipientRedeliveryRequestAsync(new StarsRedeliveryRequestDTO { WaybillNo = waybill });

        Assert.Equal("AppendedRequestToTask", result.Data!.ActionTaken);
        Assert.Equal(Backend.Models.Enums.TaskStatus.InProgress, (await _db.Tasks.AsNoTracking().SingleAsync(t => t.Id == taskId)).Status);
    }

    [Fact]
    public async Task Integ4_RedeliveryRequest_IgnoredForCompletedDeliveredTask()
    {
        const string waybill = "WB-LIFE-005";
        await SeedPreDeliveryTaskAsync(waybill, Guid.NewGuid(), Backend.Models.Enums.TaskStatus.Completed, "Delivered");
        var service = CreateService();

        var result = await service.ProcessRecipientRedeliveryRequestAsync(new StarsRedeliveryRequestDTO { WaybillNo = waybill });

        Assert.Equal("NoActiveFollowUp", result.Data!.ActionTaken);
        Assert.Empty(await _db.TaskComments.ToListAsync());
    }

    [Fact]
    public async Task Integ4_FailureOnLegacyOpenFollowUp_StillAppendsToLegacyTask()
    {
        const string waybill = "WB-LEGACY-001";
        var (legacyId, handler) = await SeedFollowUpAsync(waybill, comments:
            ("[Failure Follow-up Logged] Type: Failed Delivery | Attempt #1", DateTime.UtcNow.AddMinutes(-30)));
        var service = CreateService(new HttpClient(handler.Object));

        var result = await service.ProcessFailureFollowUpAsync(FailureDto(waybill, Guid.NewGuid(), 2));

        Assert.Equal(legacyId, result.Data!.FollowUpTaskId);
        Assert.Equal("AddedRemark", result.Data.ActionTaken);
        Assert.Equal(1, await _db.Tasks.CountAsync());
    }

    [Fact]
    public async Task Integ4_ExpiredWindow_ReturnsReusedPreDeliveryTask_ButProtectsRequestedOne()
    {
        var coordId = Guid.NewGuid();
        var (expiredId, handler) = await SeedPreDeliveryTaskAsync("WB-EXP-001", coordId, dmsStatus: "Failed");
        var (protectedId, _) = await SeedPreDeliveryTaskAsync("WB-EXP-002", coordId, dmsStatus: "Failed");
        var (freshId, _) = await SeedPreDeliveryTaskAsync("WB-EXP-003", coordId, dmsStatus: "Failed");

        void Comment(Guid id, string text, DateTime at) => _db.TaskComments.Add(new TaskComment
        {
            Id = Guid.NewGuid(), TaskId = id, AuthorId = coordId, Content = text, CreatedAt = at
        });
        var old = DateTime.UtcNow.AddDays(-3);
        Comment(expiredId, "[Failure Follow-up Logged] Type: Failed Delivery | Attempt #1", old);
        Comment(protectedId, "[Failure Follow-up Logged] Type: Failed Delivery | Attempt #1", old);
        Comment(protectedId, "[Recipient Redelivery Request Received]", old.AddHours(1));
        Comment(freshId, "[Failure Follow-up Logged] Type: Failed Delivery | Attempt #1", DateTime.UtcNow.AddHours(-1));
        await _db.SaveChangesAsync();
        var service = CreateService(new HttpClient(handler.Object));

        var result = await service.CheckExpiredRedeliveryWindowsAsync();

        Assert.Equal(1, result.Data);
        var expired = await _db.Tasks.AsNoTracking().SingleAsync(t => t.Id == expiredId);
        Assert.Equal(Backend.Models.Enums.TaskStatus.Completed, expired.Status);
        Assert.Equal("Returned", (await _db.TaskDeliveryDetails.AsNoTracking().SingleAsync(d => d.TaskId == expiredId)).DmsStatus);
        Assert.Equal(Backend.Models.Enums.TaskStatus.InProgress, (await _db.Tasks.AsNoTracking().SingleAsync(t => t.Id == protectedId)).Status);
        Assert.Equal(Backend.Models.Enums.TaskStatus.InProgress, (await _db.Tasks.AsNoTracking().SingleAsync(t => t.Id == freshId)).Status);
        handler.Protected().Verify("SendAsync", Times.Once(),
            ItExpr.Is<HttpRequestMessage>(r => r.RequestUri!.ToString().Contains("/redelivery-decision")), ItExpr.IsAny<CancellationToken>());
    }

    // DMS reuses auto-increment order IDs after a reseed: the waybill decides whether an incoming
    // pending order is already linked to a STARS delivery; OrderId only counts when one side has no waybill.
    [Theory]
    // 1. Same OrderId, different waybills -> ID collision, the new order stays visible.
    [InlineData(205, "WB-2026-000205", "WB-2026-918672", true)]
    // 2. Same waybill (different case/whitespace) with a different OrderId -> already linked.
    [InlineData(150, " wb-2026-918672 ", "WB-2026-918672", false)]
    // 3. Legacy waybill-less row with the same OrderId -> already linked.
    [InlineData(205, null, "WB-2026-918672", false)]
    // 4. Incoming order without a waybill falls back to OrderId, whatever the existing row holds.
    [InlineData(205, "WB-2026-000205", null, false)]
    [InlineData(205, null, "", false)]
    public async Task PendingOrders_WaybillIsAuthoritative_WhenDmsOrderIdIsReused(
        int existingOrderId, string? existingWaybill, string? incomingWaybill, bool expectVisible)
    {
        var existingTaskId = Guid.NewGuid();
        _db.Tasks.Add(new Models.Task { Id = existingTaskId, Title = "Old DMS delivery", TaskNumber = "TSK-OLD-205" });
        _db.TaskDeliveryDetails.Add(new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = existingTaskId,
            RecipientName = "Old Recipient",
            RecipientContact = "09170000205",
            DeliveryAddress = "Pasig",
            DmsOrderId = existingOrderId,
            DmsWaybillNo = existingWaybill,
            DmsStatus = "Delivered"
        });
        await _db.SaveChangesAsync();

        var waybillJson = incomingWaybill == null ? "null" : $@"""{incomingWaybill}""";
        var pendingJson = $@"[{{
            ""orderId"": 205,
            ""waybillNo"": {waybillJson},
            ""clientName"": ""LAZADA PHILIPPINES"",
            ""recipientName"": ""New Recipient"",
            ""orderDate"": ""2026-12-10T12:40:31Z"",
            ""status"": ""Pending""
        }}]";
        var incoming = new DmsPendingOrderDTO
        {
            OrderId = 205,
            WaybillNo = incomingWaybill!,
            ClientName = "LAZADA PHILIPPINES",
            RecipientName = "New Recipient",
            OrderDate = new DateTime(2026, 12, 10, 12, 40, 31, DateTimeKind.Utc),
            Status = "Pending"
        };

        var handler = new Mock<HttpMessageHandler>();
        handler.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.Is<HttpRequestMessage>(r => r.RequestUri!.ToString().Contains("/api/integration/stars/pending-orders")),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(() => new HttpResponseMessage
            {
                StatusCode = HttpStatusCode.OK,
                Content = new StringContent(pendingJson, System.Text.Encoding.UTF8, "application/json")
            });
        var service = CreateService(new HttpClient(handler.Object));

        // Pre-Delivery Validation list
        var pending = await service.GetPendingOrdersAsync();
        Assert.True(pending.IsSuccess);
        Assert.Equal(expectVisible, pending.Data!.Any(o => o.OrderId == 205));

        // Delivery Summary (filtered through GetPendingOrdersAsync)
        var deliveries = await service.GetAllDeliveriesAsync();
        Assert.True(deliveries.IsSuccess);
        Assert.Single(deliveries.Data!, d => d.TaskId == existingTaskId);
        Assert.Equal(expectVisible ? 2 : 1, deliveries.Data!.Count);

        // Delivery Summary's own dedup, fed the unfiltered DMS list through the pending-orders cache
        using var cache = new Microsoft.Extensions.Caching.Memory.MemoryCache(new Microsoft.Extensions.Caching.Memory.MemoryCacheOptions());
        Microsoft.Extensions.Caching.Memory.CacheExtensions.Set(cache, "dms_pending_orders_cache",
            ApiResponseDTO<List<DmsPendingOrderDTO>>.Success(new List<DmsPendingOrderDTO> { incoming }));
        var cachedDeliveries = await CreateService(new HttpClient(handler.Object), cache).GetAllDeliveriesAsync();
        Assert.True(cachedDeliveries.IsSuccess);
        Assert.Single(cachedDeliveries.Data!, d => d.TaskId == existingTaskId);
        Assert.Equal(expectVisible ? 2 : 1, cachedDeliveries.Data!.Count);
        if (expectVisible)
        {
            var added = Assert.Single(cachedDeliveries.Data!, d => d.TaskId == Guid.Empty);
            Assert.Equal(incomingWaybill, added.DmsWaybillNo);
            Assert.Equal(205, added.DmsOrderId);
        }
    }
}