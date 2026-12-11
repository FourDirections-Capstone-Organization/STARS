using System.ComponentModel.DataAnnotations;

namespace Backend.Models.DTOs;

public class DuplicateCheckDTO
{
    [Required]
    [MaxLength(150)]
    public string Title { get; set; } = string.Empty;

    [MaxLength(2000)]
    public string? Description { get; set; }

    /// <summary>
    /// Task creation mode: null / "stars" (regular task), "foms_client", "dms_pre_delivery",
    /// "foms_endorsement", "foms_liquidation" or "foms_collection". Record-keyed sources are
    /// checked by exact external key instead of text similarity.
    /// </summary>
    [MaxLength(50)]
    public string? IntegrationSource { get; set; }

    /// <summary>
    /// External record key for record-keyed sources: DMS waybill number, FOMS invoice number
    /// or FOMS liquidation request id.
    /// </summary>
    [MaxLength(100)]
    public string? ExternalReferenceKey { get; set; }

    /// <summary>DMS order id, used only when no waybill number is available.</summary>
    public int? DmsOrderId { get; set; }

    /// <summary>Task to leave out of the check (e.g. the integration's own staging placeholder).</summary>
    public Guid? ExcludeTaskId { get; set; }
}

public class DuplicateCheckResultDTO
{
    public bool HasDuplicates { get; set; }
    public int MatchCount { get; set; }
    public List<DuplicateMatchDTO> Matches { get; set; } = new();
}

public class DuplicateMatchDTO
{
    public Guid TaskId { get; set; }
    public string Title { get; set; } = string.Empty;
    public string Status { get; set; } = string.Empty;
    public double SimilarityPercentage { get; set; }
    public DateTime CreatedAt { get; set; }

    // Display fields, so clients do not need a GET /api/Task/{id} per match.
    public string? TaskNumber { get; set; }
    public string? Description { get; set; }
    public DateTime? Deadline { get; set; }
    public string? Priority { get; set; }
    public string? AssigneeName { get; set; }
}

public class DuplicateDecisionDTO
{
    [Required]
    [MaxLength(150)]
    public string Title { get; set; } = string.Empty;

    [MaxLength(2000)]
    public string? Description { get; set; }

    [Required]
    public string Decision { get; set; } = string.Empty;

    public int MatchCount { get; set; }

    public double? TopSimilarity { get; set; }

    public List<Guid>? MatchedTaskIds { get; set; }
}
