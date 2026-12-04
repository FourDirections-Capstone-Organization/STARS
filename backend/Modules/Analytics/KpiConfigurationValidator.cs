using System.ComponentModel.DataAnnotations;
using Backend.Models.DTOs;
using Backend.Models.Enums;

namespace Backend.Modules.Analytics;

public static class KpiConfigurationValidator
{
    private const double Epsilon = 0.01;

    /// <summary>Fixed-formula standard template codes (FR-056). Their formulas cannot be edited.</summary>
    public static readonly IReadOnlySet<string> StandardMetricCodes = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "OTIF",
        "ORDER_ACCURACY",
        "COMPLETION_RATE",
        "TASK_COMPLETION_RATE",
        "AHT",
        "AVERAGE_HANDLING_TIME"
    };

    public static readonly IReadOnlyList<string> ReportingPeriodTypes =
        new[] { "Daily", "Weekly", "Monthly", "Quarterly", "Annual", "YTD", "Custom" };

    public static readonly IReadOnlyList<string> CalendarTypes = new[] { "Calendar", "Fiscal" };

    /// <summary>Returns the canonical spelling of a value from an allowed list, or null when not allowed.</summary>
    public static string? Canonicalize(string? value, IReadOnlyList<string> allowed)
    {
        if (string.IsNullOrWhiteSpace(value)) return null;
        var trimmed = value.Trim();
        return allowed.FirstOrDefault(a => string.Equals(a, trimmed, StringComparison.OrdinalIgnoreCase));
    }

    public static (bool IsValid, List<string> Errors) ValidateConfiguration(
        KpiConfigurationRequestDTO dto,
        bool requireProspectiveFutureStart = false,
        DateTime? referenceUtcNow = null)
    {
        var errors = new List<string>();

        if (dto == null)
        {
            errors.Add("Configuration request cannot be null.");
            return (false, errors);
        }

        var validationContext = new ValidationContext(dto);
        var annotationResults = new List<ValidationResult>();
        Validator.TryValidateObject(dto, validationContext, annotationResults, validateAllProperties: true);

        foreach (var result in annotationResults)
        {
            if (!string.IsNullOrWhiteSpace(result.ErrorMessage))
            {
                errors.Add(result.ErrorMessage);
            }
        }

        // Role-first (FR-058): TargetRole is required, DepartmentId is an optional override scope.
        if (string.IsNullOrWhiteSpace(dto.TargetRole))
        {
            errors.Add("Target role is required.");
        }
        else if (!Enum.TryParse<UserRole>(dto.TargetRole.Trim(), ignoreCase: true, out _))
        {
            errors.Add($"Invalid target role '{dto.TargetRole}'.");
        }

        // Prospective dates validation (FR-062)
        var now = referenceUtcNow ?? DateTime.UtcNow;
        if (requireProspectiveFutureStart && dto.EffectiveStartDate.Date < now.Date)
        {
            errors.Add("Prospective configuration effective start date cannot be in the past.");
        }

        if (dto.EffectiveEndDate.HasValue && dto.EffectiveEndDate.Value <= dto.EffectiveStartDate)
        {
            errors.Add("Effective end date must be strictly after the effective start date.");
        }

        // Overall score threshold hierarchy (0 to 100, Green >= Amber >= Red)
        if (dto.OverallGreenThreshold < dto.OverallAmberThreshold || dto.OverallAmberThreshold < dto.OverallRedThreshold)
        {
            errors.Add($"Overall Green threshold ({dto.OverallGreenThreshold}) must be >= Amber threshold ({dto.OverallAmberThreshold}), and Amber must be >= Red threshold ({dto.OverallRedThreshold}).");
        }

        // Shared calculation parameters (FR-061)
        if (dto.OnTimeGraceWindowMinutes < 0)
        {
            errors.Add("On-time grace window (minutes) cannot be negative.");
        }

        if (dto.MinimumTaskCount < 0)
        {
            errors.Add("Minimum task count cannot be negative.");
        }

        if (dto.NewHireGraceDays < 0)
        {
            errors.Add("New-hire grace period (days) cannot be negative.");
        }

        if (dto.FiscalYearStartMonth < 1 || dto.FiscalYearStartMonth > 12)
        {
            errors.Add("Fiscal year start month must be between 1 and 12.");
        }

        if (Canonicalize(dto.ReportingPeriodType, ReportingPeriodTypes) == null)
        {
            errors.Add($"Invalid reporting period '{dto.ReportingPeriodType}'. Allowed: {string.Join(", ", ReportingPeriodTypes)}.");
        }

        if (Canonicalize(dto.CalendarType, CalendarTypes) == null)
        {
            errors.Add($"Invalid calendar type '{dto.CalendarType}'. Allowed: {string.Join(", ", CalendarTypes)}.");
        }

        // Items validation (multiple KPIs per role are allowed; weights must total 100%)
        if (dto.Items == null || dto.Items.Count == 0)
        {
            errors.Add("At least one KPI item is required in the configuration.");
            return (false, errors.Distinct().ToList());
        }

        // 100% weight sum validation (FR-060)
        double totalWeight = Math.Round(dto.Items.Sum(i => i.Weight), 2);
        if (Math.Abs(totalWeight - 100.0) > Epsilon)
        {
            errors.Add($"Total item weights must sum to exactly 100% (current sum: {totalWeight}%).");
        }

        // Unique metric codes
        var duplicateCodes = dto.Items
            .GroupBy(i => i.MetricCode, StringComparer.OrdinalIgnoreCase)
            .Where(g => g.Count() > 1)
            .Select(g => g.Key)
            .ToList();

        if (duplicateCodes.Count > 0)
        {
            errors.Add($"Duplicate metric codes found: {string.Join(", ", duplicateCodes)}.");
        }

        // Item level validation
        var parser = new SafeFormulaParser();
        var registry = new KpiVariableRegistry();
        var allowedVars = registry.GetAllowedVariableNames();

        for (int i = 0; i < dto.Items.Count; i++)
        {
            var item = dto.Items[i];
            var itemContext = new ValidationContext(item);
            var itemAnnotationResults = new List<ValidationResult>();
            Validator.TryValidateObject(item, itemContext, itemAnnotationResults, validateAllProperties: true);

            foreach (var r in itemAnnotationResults)
            {
                if (!string.IsNullOrWhiteSpace(r.ErrorMessage))
                {
                    errors.Add($"Item[{i}] '{item.Name}': {r.ErrorMessage}");
                }
            }

            var customItemErrors = item.Validate(itemContext);
            foreach (var r in customItemErrors)
            {
                if (!string.IsNullOrWhiteSpace(r.ErrorMessage))
                {
                    errors.Add($"Item[{i}] '{item.Name}': {r.ErrorMessage}");
                }
            }

            if (item.IsCustomFormula)
            {
                if (string.IsNullOrWhiteSpace(item.CustomFormula))
                {
                    errors.Add($"Item[{i}] '{item.Name}': Custom formula is required when IsCustomFormula is enabled.");
                }
                else
                {
                    var formulaResult = parser.Validate(item.CustomFormula, allowedVars);
                    if (!formulaResult.IsValid)
                    {
                        errors.Add($"Item[{i}] '{item.Name}': Custom formula error: {formulaResult.ErrorMessage}");
                    }
                }
            }
            else if (!string.IsNullOrWhiteSpace(item.MetricCode) && !StandardMetricCodes.Contains(item.MetricCode.Trim()))
            {
                // Non-custom items must reference one of the fixed standard templates (FR-056).
                errors.Add($"Item[{i}] '{item.Name}': Unknown standard KPI template '{item.MetricCode}'. Use a standard template ({string.Join(", ", StandardMetricCodes)}) or enable a custom formula.");
            }
        }

        var distinctErrors = errors.Distinct().ToList();
        return (distinctErrors.Count == 0, distinctErrors);
    }
}
