using Backend.Middleware;
using Backend.Modules.TaskManagement;
using FluentAssertions;
using Microsoft.AspNetCore.Http;
using Moq;
using Xunit;

namespace Backend.Tests.Analytics;

/// <summary>
/// FR-063: rejected (403) access to Manager-only KPI configuration endpoints is audit-logged.
/// </summary>
public class KpiAccessDeniedMiddlewareTests
{
    private static async Task<Mock<IAuditLogService>> InvokeAsync(string path, string method, int statusCode)
    {
        var audit = new Mock<IAuditLogService>();
        var middleware = new AuditLogAccessMiddleware(ctx =>
        {
            ctx.Response.StatusCode = statusCode;
            return Task.CompletedTask;
        });

        var context = new DefaultHttpContext();
        context.Request.Path = path;
        context.Request.Method = method;

        await middleware.InvokeAsync(context, audit.Object);
        return audit;
    }

    [Theory]
    [InlineData("/api/kpi/configurations", "GET")]
    [InlineData("/api/kpi/configurations/3f2504e0-4f89-11d3-9a0c-0305e82c3301", "PUT")]
    [InlineData("/api/kpi/configurations/history", "GET")]
    [InlineData("/api/kpi/formula/variables", "GET")]
    [InlineData("/api/kpi/variables", "GET")]
    [InlineData("/api/kpi/test-formula", "POST")]
    [InlineData("/api/kpi/departments/3f2504e0-4f89-11d3-9a0c-0305e82c3301/roles", "GET")]
    public async Task Forbidden_OnKpiConfigurationEndpoints_LogsAccessDenied(string path, string method)
    {
        var audit = await InvokeAsync(path, method, StatusCodes.Status403Forbidden);

        audit.Verify(a => a.LogAccessDeniedAsync(It.IsAny<Guid?>(), It.IsAny<string?>(), "KpiConfiguration"), Times.Once);
    }

    [Theory]
    [InlineData("/api/kpi/configurations", StatusCodes.Status200OK)]
    [InlineData("/api/kpi/scope", StatusCodes.Status403Forbidden)]
    [InlineData("/api/kpi/scorecard", StatusCodes.Status403Forbidden)]
    public async Task OtherResponses_AreNotLoggedAsKpiConfigurationAccessDenied(string path, int statusCode)
    {
        var audit = await InvokeAsync(path, "GET", statusCode);

        audit.Verify(a => a.LogAccessDeniedAsync(It.IsAny<Guid?>(), It.IsAny<string?>(), It.IsAny<string>()), Times.Never);
    }

    [Fact]
    public async Task Forbidden_OnAuditLogs_StillLogsAuditLogTarget()
    {
        var audit = await InvokeAsync("/api/audit-logs", "GET", StatusCodes.Status403Forbidden);

        audit.Verify(a => a.LogAccessDeniedAsync(It.IsAny<Guid?>(), It.IsAny<string?>(), "AuditLog"), Times.Once);
    }
}
