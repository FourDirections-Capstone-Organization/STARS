using Microsoft.EntityFrameworkCore;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;

namespace Backend.Modules.Utilities;

/// <summary>
/// Duplicate task detection (U-001, Defect #94).
/// - Regular STARS tasks (and foms_client) are compared by text similarity against active
///   operational STARS tasks only: completed, cancelled and DMS/FOMS-linked tasks are ignored.
/// - Record-keyed DMS/FOMS sources are compared by exact external key against active,
///   assigned tasks of the same integration only, so boilerplate titles never collide.
/// </summary>
public class DuplicateDetectionService : IDuplicateDetectionService
{
    public const string SourceDmsPreDelivery = "dms_pre_delivery";
    public const string SourceFomsEndorsement = "foms_endorsement";
    public const string SourceFomsLiquidation = "foms_liquidation";
    public const string SourceFomsCollection = "foms_collection";

    private readonly AppDbContext _db;
    private const double SimilarityThreshold = 0.60;
    private const double TitleWeight = 0.60;
    private const double DescriptionWeight = 0.40;

    private static readonly char[] TokenDelimiters =
    {
        ' ', '\t', '\n', '\r', '.', ',', ';', ':', '!', '?', '(', ')', '[', ']', '{', '}', '"', '\''
    };

    private static readonly HashSet<string> StopWords = new(StringComparer.OrdinalIgnoreCase)
    {
        "a", "an", "the", "and", "or", "but", "in", "on", "at", "to", "for",
        "of", "with", "by", "is", "are", "was", "were", "be", "been", "being",
        "have", "has", "had", "do", "does", "did", "will", "would", "could",
        "should", "may", "might", "can", "shall", "it", "its", "this", "that",
        "these", "those", "i", "you", "he", "she", "we", "they", "me", "him",
        "her", "us", "them", "my", "your", "his", "our", "their"
    };

    public DuplicateDetectionService(AppDbContext db)
    {
        _db = db;
    }

    public async Task<ApiResponseDTO<DuplicateCheckResultDTO>> CheckForDuplicatesAsync(
        string title,
        string? description,
        Guid? excludeTaskId = null,
        string? integrationSource = null,
        string? externalReferenceKey = null,
        int? dmsOrderId = null)
    {
        var source = integrationSource?.Trim().ToLowerInvariant();
        var key = externalReferenceKey?.Trim().ToUpperInvariant();
        if (string.IsNullOrEmpty(key)) key = null;

        var similarityById = source switch
        {
            SourceDmsPreDelivery => await FindDmsKeyMatchesAsync(key, dmsOrderId, excludeTaskId),
            SourceFomsEndorsement => await FindFomsEndorsementKeyMatchesAsync(key, excludeTaskId),
            SourceFomsLiquidation => await FindFomsLiquidationKeyMatchesAsync(key, excludeTaskId),
            SourceFomsCollection => await FindFomsCollectionKeyMatchesAsync(key, excludeTaskId),
            _ => await FindStarsSimilarityMatchesAsync(title, description, excludeTaskId)
        };

        var matches = await BuildMatchesAsync(similarityById);

        var result = new DuplicateCheckResultDTO
        {
            HasDuplicates = matches.Count > 0,
            MatchCount = matches.Count,
            Matches = matches
        };

        return ApiResponseDTO<DuplicateCheckResultDTO>.Success(result);
    }

    // ── Regular STARS tasks: text similarity over active, non-integration tasks ──

    private async Task<Dictionary<Guid, double>> FindStarsSimilarityMatchesAsync(
        string title, string? description, Guid? excludeTaskId)
    {
        var query = ActiveTasks(excludeTaskId)
            .Where(t => !_db.TaskDeliveryDetails.Any(d => d.TaskId == t.Id)
                     && !_db.TaskFomsInvoiceDetails.Any(d => d.TaskId == t.Id)
                     && !_db.TaskFomsLiquidationDetails.Any(d => d.TaskId == t.Id)
                     && !_db.TaskFomsCollectionDetails.Any(d => d.TaskId == t.Id));

        var candidates = await query
            .Select(t => new { t.Id, t.Title, t.Description })
            .ToListAsync();

        var inputTitleWords = TokenizeText(title);
        var inputDescWords = TokenizeText(description);

        var matches = new Dictionary<Guid, double>();
        foreach (var task in candidates)
        {
            var titleSimilarity = CalculateJaccardSimilarity(inputTitleWords, TokenizeText(task.Title));
            var descSimilarity = CalculateJaccardSimilarity(inputDescWords, TokenizeText(task.Description));
            var combinedSimilarity = (titleSimilarity * TitleWeight) + (descSimilarity * DescriptionWeight);

            if (combinedSimilarity >= SimilarityThreshold)
                matches[task.Id] = Math.Round(combinedSimilarity * 100, 1);
        }

        return matches;
    }

    // ── Record-keyed integration tasks: exact key over active, assigned tasks ──

    private async Task<Dictionary<Guid, double>> FindDmsKeyMatchesAsync(
        string? waybill, int? dmsOrderId, Guid? excludeTaskId)
    {
        if (waybill == null && !dmsOrderId.HasValue)
            return new Dictionary<Guid, double>();

        var query = _db.TaskDeliveryDetails.AsNoTracking()
            .Where(d => d.Task!.Status != Models.Enums.TaskStatus.Cancelled
                     && d.Task.Status != Models.Enums.TaskStatus.Completed
                     && d.Task.Assignments.Any());

        if (excludeTaskId.HasValue)
            query = query.Where(d => d.TaskId != excludeTaskId.Value);

        // Waybill is authoritative; the order id is only trusted where a waybill is missing
        // (DMS order ids can be reused across waybills).
        if (waybill != null)
        {
            query = dmsOrderId.HasValue
                ? query.Where(d => (d.DmsWaybillNo != null && d.DmsWaybillNo.Trim().ToUpper() == waybill)
                                || ((d.DmsWaybillNo == null || d.DmsWaybillNo.Trim() == "") && d.DmsOrderId == dmsOrderId))
                : query.Where(d => d.DmsWaybillNo != null && d.DmsWaybillNo.Trim().ToUpper() == waybill);
        }
        else
        {
            query = query.Where(d => d.DmsOrderId == dmsOrderId);
        }

        return ToExactMatches(await query.Select(d => d.TaskId).Distinct().ToListAsync());
    }

    private async Task<Dictionary<Guid, double>> FindFomsEndorsementKeyMatchesAsync(string? invoiceNumber, Guid? excludeTaskId)
    {
        if (invoiceNumber == null)
            return new Dictionary<Guid, double>();

        var query = _db.TaskFomsInvoiceDetails.AsNoTracking()
            .Where(d => d.InvoiceNumber.Trim().ToUpper() == invoiceNumber
                     && d.Task!.Status != Models.Enums.TaskStatus.Cancelled
                     && d.Task.Status != Models.Enums.TaskStatus.Completed
                     && d.Task.Assignments.Any());

        if (excludeTaskId.HasValue)
            query = query.Where(d => d.TaskId != excludeTaskId.Value);

        return ToExactMatches(await query.Select(d => d.TaskId).Distinct().ToListAsync());
    }

    private async Task<Dictionary<Guid, double>> FindFomsLiquidationKeyMatchesAsync(string? requestId, Guid? excludeTaskId)
    {
        if (requestId == null)
            return new Dictionary<Guid, double>();

        var query = _db.TaskFomsLiquidationDetails.AsNoTracking()
            .Where(d => d.RequestId.Trim().ToUpper() == requestId
                     && d.CorrectionStatus != "AwaitingTask"
                     && d.Task!.Status != Models.Enums.TaskStatus.Cancelled
                     && d.Task.Status != Models.Enums.TaskStatus.Completed
                     && d.Task.Assignments.Any());

        if (excludeTaskId.HasValue)
            query = query.Where(d => d.TaskId != excludeTaskId.Value);

        return ToExactMatches(await query.Select(d => d.TaskId).Distinct().ToListAsync());
    }

    private async Task<Dictionary<Guid, double>> FindFomsCollectionKeyMatchesAsync(string? invoiceNumber, Guid? excludeTaskId)
    {
        if (invoiceNumber == null)
            return new Dictionary<Guid, double>();

        var query = _db.TaskFomsCollectionDetails.AsNoTracking()
            .Where(d => d.InvoiceNumber.Trim().ToUpper() == invoiceNumber
                     && d.Task!.Status != Models.Enums.TaskStatus.Cancelled
                     && d.Task.Status != Models.Enums.TaskStatus.Completed
                     && d.Task.Assignments.Any());

        if (excludeTaskId.HasValue)
            query = query.Where(d => d.TaskId != excludeTaskId.Value);

        return ToExactMatches(await query.Select(d => d.TaskId).Distinct().ToListAsync());
    }

    // ── Helpers ──

    private IQueryable<Models.Task> ActiveTasks(Guid? excludeTaskId)
    {
        var query = _db.Tasks.AsNoTracking()
            .Where(t => t.Status != Models.Enums.TaskStatus.Cancelled
                     && t.Status != Models.Enums.TaskStatus.Completed);

        if (excludeTaskId.HasValue)
            query = query.Where(t => t.Id != excludeTaskId.Value);

        return query;
    }

    private static Dictionary<Guid, double> ToExactMatches(List<Guid> taskIds) =>
        taskIds.ToDictionary(id => id, _ => 100.0);

    /// <summary>
    /// Loads display fields for the matched tasks only (usually a handful), so the
    /// candidate scan itself stays narrow.
    /// </summary>
    private async Task<List<DuplicateMatchDTO>> BuildMatchesAsync(Dictionary<Guid, double> similarityById)
    {
        if (similarityById.Count == 0)
            return new List<DuplicateMatchDTO>();

        var ids = similarityById.Keys.ToList();
        var rows = await _db.Tasks.AsNoTracking()
            .Where(t => ids.Contains(t.Id))
            .Select(t => new
            {
                t.Id,
                t.TaskNumber,
                t.Title,
                t.Description,
                t.Status,
                t.PriorityLevel,
                t.Deadline,
                t.CreatedAt,
                Assignee = t.Assignments
                    .OrderBy(a => a.AssignedAt)
                    .Select(a => new
                    {
                        a.AssignedUser!.FirstName,
                        a.AssignedUser.MiddleName,
                        a.AssignedUser.LastName,
                        a.AssignedUser.Suffix
                    })
                    .FirstOrDefault()
            })
            .ToListAsync();

        return rows
            .Select(t => new DuplicateMatchDTO
            {
                TaskId = t.Id,
                TaskNumber = t.TaskNumber,
                Title = t.Title,
                Description = t.Description,
                Status = MapStatusDisplay(t.Status),
                Priority = t.PriorityLevel.ToString(),
                Deadline = t.Deadline,
                CreatedAt = t.CreatedAt,
                AssigneeName = t.Assignee == null
                    ? null
                    : string.Join(" ", new[] { t.Assignee.FirstName, t.Assignee.MiddleName, t.Assignee.LastName, t.Assignee.Suffix }
                        .Where(p => !string.IsNullOrWhiteSpace(p))
                        .Select(p => p!.Trim())),
                SimilarityPercentage = similarityById[t.Id]
            })
            .OrderByDescending(m => m.SimilarityPercentage)
            .ThenByDescending(m => m.CreatedAt)
            .ToList();
    }

    private static string MapStatusDisplay(Models.Enums.TaskStatus status)
    {
        return status switch
        {
            Models.Enums.TaskStatus.NotStarted => "Not Started",
            Models.Enums.TaskStatus.InProgress => "In Progress",
            Models.Enums.TaskStatus.DonePendingReview => "Done/Pending Review",
            Models.Enums.TaskStatus.OnHold => "On Hold",
            Models.Enums.TaskStatus.Cancelled => "Cancelled",
            _ => status.ToString()
        };
    }

    private static HashSet<string> TokenizeText(string? text)
    {
        var words = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (string.IsNullOrWhiteSpace(text))
            return words;

        foreach (var word in text.ToLowerInvariant().Split(TokenDelimiters, StringSplitOptions.RemoveEmptyEntries))
        {
            if (word.Length > 1 && !StopWords.Contains(word))
                words.Add(word);
        }

        return words;
    }

    private static double CalculateJaccardSimilarity(HashSet<string> setA, HashSet<string> setB)
    {
        if (setA.Count == 0 && setB.Count == 0)
            return 0;

        var (smaller, larger) = setA.Count <= setB.Count ? (setA, setB) : (setB, setA);
        var intersection = 0;
        foreach (var word in smaller)
        {
            if (larger.Contains(word))
                intersection++;
        }

        var union = setA.Count + setB.Count - intersection;
        return union == 0 ? 0 : (double)intersection / union;
    }
}
