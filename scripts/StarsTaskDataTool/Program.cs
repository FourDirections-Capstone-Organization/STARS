using Backend.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Npgsql;

namespace StarsTaskDataTool;

/// <summary>
/// One-time "Test" task cleanup and production task seeding for STARS.
///
///   dotnet run --project scripts/StarsTaskDataTool -- [options]
///
///   --dry-run                   Read-only report (default).
///   --execute                   Clean up and seed in one transaction (asks for confirmation).
///   --cleanup-only              With --execute: only remove "Test" tasks.
///   --seed-only                 With --execute: only seed tasks.
///   --count &lt;n&gt;                 Tasks to seed (default 300).
///   --seed &lt;int&gt;               Random seed for a reproducible distribution.
///   --connection &lt;string&gt;       PostgreSQL connection string. Otherwise ConnectionStrings__DefaultConnection
///                               from the environment, then from the repository .env file.
///   --uploads-dir &lt;path&gt;        Upload root used by the backend (default: backend/uploads).
///   --include-substring-matches Also remove titles containing "test" inside a word (e.g. "Latest").
///   --yes                       Skip the confirmation prompt for --execute.
/// </summary>
public static class Program
{
    public static async Task<int> Main(string[] args)
    {
        CliOptions cli;
        try { cli = CliOptions.Parse(args); }
        catch (ArgumentException ex)
        {
            Console.Error.WriteLine($"Error: {ex.Message}");
            Console.Error.WriteLine("Run with --help for usage.");
            return 2;
        }
        if (cli.Help)
        {
            Console.WriteLine(Usage);
            return 0;
        }

        var connectionString = ResolveConnectionString(cli.Connection);
        if (string.IsNullOrWhiteSpace(connectionString))
        {
            Console.Error.WriteLine("Error: no connection string. Pass --connection or set ConnectionStrings__DefaultConnection.");
            return 2;
        }
        var uploadRoot = cli.UploadsDir ?? DefaultUploadRoot();

        using var loggerFactory = LoggerFactory.Create(b => b
            .AddSimpleConsole(o => { o.SingleLine = true; o.TimestampFormat = "HH:mm:ss "; })
            .SetMinimumLevel(LogLevel.Warning));
        var logger = loggerFactory.CreateLogger("StarsTaskDataTool");

        var dbOptions = new DbContextOptionsBuilder<AppDbContext>()
            .UseNpgsql(connectionString, o => o.CommandTimeout(180))
            .Options;
        await using var db = new AppDbContext(dbOptions);

        var runner = new TaskMaintenanceRunner(db, uploadRoot, logger);
        var options = new TaskMaintenanceOptions
        {
            Count = cli.Count,
            Seed = cli.Seed,
            IncludeSubstringMatches = cli.IncludeSubstringMatches
        };

        PrintHeader(connectionString, runner.UploadRoot, cli);

        try
        {
            var report = await runner.AnalyzeAsync(options);
            ReportPrinter.PrintAnalysis(report, cli.Cleanup, cli.Seeding);

            if (!cli.Execute)
            {
                Console.WriteLine();
                Console.WriteLine("Dry run only: nothing was changed. Re-run with --execute to apply.");
                return 0;
            }

            if (!Confirm(cli, report))
            {
                Console.WriteLine("Aborted: nothing was changed.");
                return 1;
            }

            var result = await runner.ExecuteAsync(options, cli.Cleanup, cli.Seeding);
            ReportPrinter.PrintExecution(result);
            return 0;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine();
            Console.Error.WriteLine($"FAILED (transaction rolled back): {ex.GetType().Name}: {ex.Message}");
            if (ex.InnerException is not null) Console.Error.WriteLine($"  Inner: {ex.InnerException.Message}");
            return 1;
        }
    }

    private static bool Confirm(CliOptions cli, AnalysisReport report)
    {
        if (cli.Yes) return true;
        if (Console.IsInputRedirected)
        {
            Console.Error.WriteLine("Refusing to --execute without --yes when input is not interactive.");
            return false;
        }
        Console.WriteLine();
        var parts = new List<string>();
        if (cli.Cleanup) parts.Add($"DELETE {report.Cleanup.Tasks.Count} \"Test\" task(s) and their dependent rows/files");
        if (cli.Seeding) parts.Add($"INSERT {cli.Count} new tasks");
        Console.Write($"This will {string.Join(" and ", parts)}. Make sure a pg_dump backup exists. Type 'yes' to continue: ");
        return string.Equals(Console.ReadLine()?.Trim(), "yes", StringComparison.OrdinalIgnoreCase);
    }

    private static void PrintHeader(string connectionString, string uploadRoot, CliOptions cli)
    {
        string target;
        try
        {
            var csb = new NpgsqlConnectionStringBuilder(connectionString);
            target = $"Host '{csb.Host}', Port {csb.Port}, Database '{csb.Database}', User '{csb.Username}'";
        }
        catch { target = "(unparsed connection string)"; }

        var mode = !cli.Execute ? "DRY RUN (read-only)"
            : cli.Cleanup && cli.Seeding ? "EXECUTE (cleanup + seed)"
            : cli.Cleanup ? "EXECUTE (cleanup only)" : "EXECUTE (seed only)";
        Console.WriteLine("=== STARS Task Data Tool ===");
        Console.WriteLine($"Mode      : {mode}");
        Console.WriteLine($"Database  : {target}");
        Console.WriteLine($"Uploads   : {uploadRoot}");
        Console.WriteLine($"Seed size : {cli.Count}{(cli.Seed.HasValue ? $" (random seed {cli.Seed})" : "")}");
    }

    private static string? ResolveConnectionString(string? fromArgs)
    {
        if (!string.IsNullOrWhiteSpace(fromArgs)) return fromArgs;
        foreach (var key in new[] { "ConnectionStrings__DefaultConnection", "ConnectionStrings:DefaultConnection" })
        {
            var env = Environment.GetEnvironmentVariable(key);
            if (!string.IsNullOrWhiteSpace(env)) return env;
        }

        var repoRoot = FindRepoRoot();
        var envFile = repoRoot is null ? null : Path.Combine(repoRoot, ".env");
        if (envFile is null || !File.Exists(envFile)) return null;
        foreach (var raw in File.ReadLines(envFile))
        {
            var line = raw.Trim();
            if (!line.StartsWith("ConnectionStrings__DefaultConnection=", StringComparison.Ordinal)) continue;
            var value = line["ConnectionStrings__DefaultConnection=".Length..].Trim().Trim('"', '\'');
            return string.IsNullOrWhiteSpace(value) ? null : value;
        }
        return null;
    }

    private static string DefaultUploadRoot()
    {
        var repoRoot = FindRepoRoot();
        return repoRoot is null
            ? Path.Combine(Directory.GetCurrentDirectory(), "uploads")
            : Path.Combine(repoRoot, "backend", "uploads");
    }

    /// <summary>Walks up from the working and binary directories to the folder holding backend/Backend.csproj.</summary>
    private static string? FindRepoRoot()
    {
        foreach (var start in new[] { Directory.GetCurrentDirectory(), AppContext.BaseDirectory })
        {
            var dir = new DirectoryInfo(start);
            while (dir is not null)
            {
                if (File.Exists(Path.Combine(dir.FullName, "backend", "Backend.csproj"))) return dir.FullName;
                dir = dir.Parent;
            }
        }
        return null;
    }

    private const string Usage = """
        STARS Task Data Tool - one-time "Test" task cleanup and production task seeding

        dotnet run --project scripts/StarsTaskDataTool -- [options]

          --dry-run                   Read-only report (default)
          --execute                   Clean up and seed in one transaction (asks for confirmation)
          --cleanup-only              With --execute: only remove "Test" tasks
          --seed-only                 With --execute: only seed tasks
          --count <n>                 Tasks to seed (default 300)
          --seed <int>                Random seed for a reproducible distribution
          --connection <string>       PostgreSQL connection string (default: ConnectionStrings__DefaultConnection
                                      from the environment, then the repository .env file)
          --uploads-dir <path>        Upload root used by the backend (default: backend/uploads)
          --include-substring-matches Also remove titles with "test" inside a word (e.g. "Latest")
          --yes                       Skip the confirmation prompt for --execute
        """;
}

internal sealed class CliOptions
{
    public bool Execute { get; private set; }
    public bool Cleanup { get; private set; } = true;
    public bool Seeding { get; private set; } = true;
    public int Count { get; private set; } = 300;
    public int? Seed { get; private set; }
    public string? Connection { get; private set; }
    public string? UploadsDir { get; private set; }
    public bool IncludeSubstringMatches { get; private set; }
    public bool Yes { get; private set; }
    public bool Help { get; private set; }

    public static CliOptions Parse(string[] args)
    {
        var o = new CliOptions();
        bool cleanupOnly = false, seedOnly = false, dryRun = false;
        for (var i = 0; i < args.Length; i++)
        {
            string Value() => i + 1 < args.Length ? args[++i] : throw new ArgumentException($"{args[i]} needs a value.");
            switch (args[i])
            {
                case "--dry-run": dryRun = true; break;
                case "--execute": o.Execute = true; break;
                case "--cleanup-only": cleanupOnly = true; break;
                case "--seed-only": seedOnly = true; break;
                case "--count":
                    o.Count = int.TryParse(Value(), out var c) && c > 0 && c <= 5000 ? c : throw new ArgumentException("--count must be 1-5000.");
                    break;
                case "--seed":
                    o.Seed = int.TryParse(Value(), out var s) ? s : throw new ArgumentException("--seed must be an integer.");
                    break;
                case "--connection": o.Connection = Value(); break;
                case "--uploads-dir": o.UploadsDir = Path.GetFullPath(Value()); break;
                case "--include-substring-matches": o.IncludeSubstringMatches = true; break;
                case "--yes": o.Yes = true; break;
                case "-h" or "--help": o.Help = true; break;
                default: throw new ArgumentException($"Unknown option '{args[i]}'.");
            }
        }
        if (dryRun && o.Execute) throw new ArgumentException("Use either --dry-run or --execute, not both.");
        if (cleanupOnly && seedOnly) throw new ArgumentException("Use either --cleanup-only or --seed-only, not both.");
        if (cleanupOnly) o.Seeding = false;
        if (seedOnly) o.Cleanup = false;
        return o;
    }
}

internal static class ReportPrinter
{
    public static void PrintAnalysis(AnalysisReport report, bool cleanup, bool seed)
    {
        var fp = report.Cleanup;
        Console.WriteLine();
        Console.WriteLine($"--- \"Test\" tasks found: {fp.Tasks.Count} ---");
        foreach (var t in fp.Tasks)
            Console.WriteLine($"  {t.TaskNumber ?? "(no number)",-10} {t.Status,-18} {t.CreatedAt:yyyy-MM-dd}  {t.Title}  [by {t.CreatedBy}]");
        if (fp.SubstringOnlyMatches.Count > 0)
        {
            Console.WriteLine($"  Kept (\"test\" only inside another word; use --include-substring-matches to remove): {fp.SubstringOnlyMatches.Count}");
            foreach (var t in fp.SubstringOnlyMatches)
                Console.WriteLine($"    {t.TaskNumber ?? "(no number)",-10} {t.Title}");
        }

        Console.WriteLine();
        Console.WriteLine("--- Dependent rows and files of those tasks ---");
        Row("TaskAssignments", fp.TaskAssignments);
        Row("TaskAttachments", fp.TaskAttachments);
        Row("TaskComments", fp.TaskComments);
        Row("TaskCommentAttachments", fp.TaskCommentAttachments);
        Row("Recommendations", fp.Recommendations);
        Row("Notifications (deleted)", fp.Notifications);
        Row("DmsDeliveryPerformances (unlinked)", fp.DmsDeliveryPerformances);
        Row("AuditLogs", fp.AuditLogs);
        Row("TaskDeliveryDetails", fp.TaskDeliveryDetails);
        Row("TaskFomsInvoiceDetails", fp.TaskFomsInvoiceDetails);
        Row("TaskFomsCollectionDetails", fp.TaskFomsCollectionDetails);
        Row("TaskFomsLiquidationDetails", fp.TaskFomsLiquidationDetails);
        Row("Referenced files (on disk)", fp.FilePaths.Count, $"({fp.FilesOnDisk} present)");
        Row("Task upload folders", fp.TaskDirectories.Count);

        var acc = report.Accounts;
        Console.WriteLine();
        Console.WriteLine("--- Active accounts that will be used (no users are created) ---");
        foreach (var (role, n) in acc.ActiveByRole) Row(role.ToString(), n);
        Console.WriteLine("  Departments (active employees):");
        foreach (var (name, n) in acc.Departments) Console.WriteLine($"    {name,-40} {n,5}");
        Console.WriteLine($"  Teams with active members: {acc.Teams.Count}");
        foreach (var (name, n) in acc.Teams) Console.WriteLine($"    {name,-40} {n,5}");

        if (seed)
        {
            Console.WriteLine();
            Console.WriteLine("--- Seed preview (generated in memory, not saved) ---");
            PrintSeed(report.SeedPreview);
        }
        if (!cleanup) Console.WriteLine("\n(cleanup disabled by --seed-only)");
    }

    public static void PrintExecution(ExecutionResult result)
    {
        Console.WriteLine();
        Console.WriteLine("=== EXECUTION COMMITTED ===");
        if (result.Cleanup is { } c)
        {
            Console.WriteLine("--- Cleanup ---");
            Row("Tasks deleted", c.TasksDeleted);
            Row("Dependent rows deleted", c.DependentRowsDeleted);
            Row("Notifications deleted", c.NotificationsDeleted);
            Row("DMS links cleared", c.DmsLinksCleared);
            Row("AuditLogs deleted", c.AuditLogsDeleted);
            Row("Files deleted", c.FilesDeleted);
            Row("Folders deleted", c.DirectoriesDeleted);
        }
        if (result.Seed is { } s)
        {
            Console.WriteLine("--- Seed ---");
            PrintSeed(s);
        }
        Console.WriteLine($"Elapsed: {result.ElapsedMilliseconds} ms");
    }

    private static void PrintSeed(SeedResult s)
    {
        Row("Tasks", s.Tasks);
        Row("Assignments", s.Assignments, $"({s.DistinctAssignees} distinct employees)");
        Row("Attachments", s.Attachments);
        Row("Comments", s.Comments);
        Row("Comment attachments", s.CommentAttachments);
        Row("Recommendations", s.Recommendations);
        Row("AuditLogs", s.AuditLogs);
        Row("Files written", s.FilesWritten);
        Row("Overdue active tasks", s.Overdue);
        Row("Late completions", s.LateCompletions);
        Row("Completed with rework history", s.ReworkHistories);
        Group("By status", s.ByStatus);
        Group("By priority", s.ByPriority);
        Group("By scope", s.ByScope);
        Group("By department", s.ByDepartment);
        Group("Assignments by role", s.ByAssigneeRole);
        Group("By creator", s.ByCreator);
        Group("Recommendations by category", s.ByRecommendationCategory);
    }

    private static void Row(string label, int value, string extra = "") => Console.WriteLine($"  {label,-38} {value,6} {extra}");

    private static void Group(string title, SortedDictionary<string, int> values)
    {
        Console.WriteLine($"  {title}:");
        foreach (var (k, v) in values) Console.WriteLine($"    {k,-44} {v,5}");
    }
}
