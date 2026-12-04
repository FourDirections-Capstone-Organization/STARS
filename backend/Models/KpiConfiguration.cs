using System.ComponentModel.DataAnnotations;

namespace Backend.Models;

public class KpiConfiguration
{
    public Guid Id { get; set; } = Guid.NewGuid();

    [Required]
    [MaxLength(150)]
    public string Title { get; set; } = string.Empty;

    [MaxLength(500)]
    public string? Description { get; set; }

    [MaxLength(50)]
    public string? TargetRole { get; set; } // e.g., "Courier", "Encoder", null for all roles

    public Guid? DepartmentId { get; set; }
    public Department? Department { get; set; }

    public DateTime EffectiveStartDate { get; set; } = DateTime.UtcNow;

    public DateTime? EffectiveEndDate { get; set; }

    public bool IsActive { get; set; } = true;

    /// <summary>
    /// Overall score threshold for Good / Green performance level (default: 85.0).
    /// </summary>
    public double OverallGreenThreshold { get; set; } = 85.0;

    /// <summary>
    /// Overall score threshold for Warning / Amber performance level (default: 70.0).
    /// </summary>
    public double OverallAmberThreshold { get; set; } = 70.0;

    /// <summary>
    /// Overall score threshold for Critical / Red performance level (default: 60.0).
    /// </summary>
    public double OverallRedThreshold { get; set; } = 60.0;

    // ── Immutable versioning (FR-062) ──────────────────────────────────────────

    /// <summary>
    /// Version number within a role's configuration lineage (starts at 1).
    /// </summary>
    public int VersionNumber { get; set; } = 1;

    /// <summary>
    /// The configuration version this one supersedes (null for the first version).
    /// </summary>
    public Guid? ParentConfigurationId { get; set; }
    public KpiConfiguration? ParentConfiguration { get; set; }

    // ── Shared calculation parameters (FR-061) ─────────────────────────────────

    /// <summary>
    /// Minutes after the deadline within which a completion still counts as on time.
    /// </summary>
    public int OnTimeGraceWindowMinutes { get; set; } = 0;

    /// <summary>
    /// Subtract time spent On Hold from handling time / SLA windows.
    /// </summary>
    public bool ExcludeOnHoldTime { get; set; } = true;

    /// <summary>
    /// Exclude cancelled tasks from KPI denominators.
    /// </summary>
    public bool ExcludeCancelledTasks { get; set; } = true;

    /// <summary>
    /// Exclude customer-caused failures from KPI denominators.
    /// </summary>
    public bool ExcludeCustomerCausedFailures { get; set; } = true;

    /// <summary>
    /// Reporting period: Daily, Weekly, Monthly, Quarterly, Annual, YTD, Custom.
    /// </summary>
    [MaxLength(20)]
    public string ReportingPeriodType { get; set; } = "Monthly";

    /// <summary>
    /// Year basis for reporting periods: Calendar or Fiscal.
    /// </summary>
    [MaxLength(20)]
    public string CalendarType { get; set; } = "Calendar";

    /// <summary>
    /// First month (1–12) of the fiscal year when CalendarType is Fiscal.
    /// </summary>
    public int FiscalYearStartMonth { get; set; } = 1;

    /// <summary>
    /// Minimum eligible task count required before an employee is scored.
    /// </summary>
    public int MinimumTaskCount { get; set; } = 0;

    /// <summary>
    /// Days after hire during which an employee is exempt from scoring.
    /// </summary>
    public int NewHireGraceDays { get; set; } = 0;

    public Guid? CreatedById { get; set; }
    public User? CreatedBy { get; set; }

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public DateTime UpdatedAt { get; set; } = DateTime.UtcNow;

    public ICollection<KpiItem> Items { get; set; } = new List<KpiItem>();
}
