using System.Security.Cryptography;
using Backend.Data;
using Backend.Models;
using Backend.Modules.Email;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.AuthenticationAndCredentials;
using Backend.Modules.TaskManagement;
using Backend.Modules.DmsIntegration;
using Backend.Modules.FomsIntegration;
using Backend.Modules.Utilities;
using Microsoft.EntityFrameworkCore;
using Microsoft.AspNetCore.Identity;

namespace Backend.Modules.UserAccountManagement;

public class UserService : IUserService
{
    private readonly AppDbContext _db;
    private readonly IEmailService _emailService;
    private readonly IEmailVerificationService _emailVerificationService;
    private readonly IAuditLogService _auditLogService;
    private readonly IDmsIntegrationService _dmsService;
    private readonly IFomsIntegrationService _fomsService;
    private readonly string _frontendUrl;
    private readonly ILogger<UserService> _logger;
    private readonly Backend.Modules.AuthenticationAndCredentials.ISessionStateCache? _sessionStateCache;
    private readonly Backend.Modules.AuthenticationAndCredentials.IMfaChallengeCache? _mfaChallengeCache;
    private readonly IEmailBackgroundQueue? _emailBackgroundQueue;
    private readonly Backend.Modules.AuthenticationAndCredentials.ILoginLockoutCache? _loginLockoutCache;
    private readonly Backend.Modules.AuthenticationAndCredentials.ITrustedDeviceCache? _trustedDeviceCache;
    private readonly ISystemDiscoveryCache? _systemDiscoveryCache;
    private static readonly System.Collections.Concurrent.ConcurrentDictionary<Guid, DateTime> _resendCredentialsCooldowns = new();

    public UserService(
        AppDbContext db,
        IEmailService emailService,
        IEmailVerificationService emailVerificationService,
        IAuditLogService auditLogService,
        IDmsIntegrationService dmsService,
        IFomsIntegrationService fomsService,
        IConfiguration configuration,
        ILogger<UserService> logger,
        Backend.Modules.AuthenticationAndCredentials.ISessionStateCache? sessionStateCache = null,
        IEmailBackgroundQueue? emailBackgroundQueue = null,
        Backend.Modules.AuthenticationAndCredentials.IMfaChallengeCache? mfaChallengeCache = null,
        Backend.Modules.AuthenticationAndCredentials.ILoginLockoutCache? loginLockoutCache = null,
        Backend.Modules.AuthenticationAndCredentials.ITrustedDeviceCache? trustedDeviceCache = null,
        ISystemDiscoveryCache? systemDiscoveryCache = null)
    {
        _systemDiscoveryCache = systemDiscoveryCache;
        _db = db;
        _emailService = emailService;
        _emailVerificationService = emailVerificationService;
        _auditLogService = auditLogService;
        _dmsService = dmsService;
        _fomsService = fomsService;
        _frontendUrl = (configuration["AppSettings:FrontendUrl"]
            ?? configuration["AppSettings__FrontendUrl"]
            ?? configuration["FrontendUrl"]
            ?? "https://stars-two-chi.vercel.app").TrimEnd('/');
        _logger = logger;
        _sessionStateCache = sessionStateCache;
        _emailBackgroundQueue = emailBackgroundQueue;
        _mfaChallengeCache = mfaChallengeCache;
        _loginLockoutCache = loginLockoutCache;
        _trustedDeviceCache = trustedDeviceCache;
    }

    public async Task<ApiResponseDTO<UserResponseDTO>> RegisterAsync(RegisterUserDTO dto, string? frontendBaseUrl = null)
    {
        // 0. Auto-correct email address typos (e.g. gmaill.com -> gmail.com, .con -> .com)
        if (!string.IsNullOrWhiteSpace(dto.Email))
        {
            dto.Email = EmailHelper.AutoCorrectEmail(dto.Email);
        }

        // 1. Determine target systems
        var targetSystems = (dto.TargetSystems != null && dto.TargetSystems.Any())
            ? dto.TargetSystems.Select(s => s.Trim().ToUpperInvariant()).Distinct().ToList()
            : new List<string> { (dto.TargetSystem ?? "STARS").Trim().ToUpperInvariant() };

        if (!targetSystems.Any())
        {
            return ApiResponseDTO<UserResponseDTO>.Failure("At least one target operational system must be selected.");
        }

        // 2. Canonicalize the Employee ID (uppercase PREFIX-NNN, sequence >= 1) and check it is unused.
        // The comparison is case-insensitive so "emp-001" cannot sit beside "EMP-001".
        dto.EmployeeNumber = EmployeeNumberHelper.NormalizeEmployeeNumber(dto.EmployeeNumber);
        if (!EmployeeNumberHelper.IsValidNewEmployeeNumber(dto.EmployeeNumber))
            return ApiResponseDTO<UserResponseDTO>.Failure(
                "Employee ID must use the format AAA-001: 3 letters, a hyphen and a number starting at 001.");

        var empNumExists = await _db.Users
            .AnyAsync(u => u.EmployeeNumber.ToUpper() == dto.EmployeeNumber);

        if (empNumExists)
            return ApiResponseDTO<UserResponseDTO>.Failure("Employee number already exists");

        // 3. Check if email already exists
        var emailExists = await _db.Users
            .AnyAsync(u => u.Email.ToLower() == dto.Email.ToLower());

        if (emailExists)
            return ApiResponseDTO<UserResponseDTO>.Failure("Email already exists");

        // 4. Cross-system uniqueness checks (concurrently when both are targeted)
        Task<ApiResponseDTO<bool>>? fomsCheckTask = null;
        Task<ApiResponseDTO<bool>>? dmsCheckTask = null;

        if (targetSystems.Contains("FOMS") && _fomsService != null && _fomsService.IsConfigured && !string.IsNullOrWhiteSpace(dto.Email))
        {
            fomsCheckTask = _fomsService.CheckUserExistsInFomsAsync(dto.Email, dto.EmployeeNumber);
        }

        if (targetSystems.Contains("DMS") && _dmsService != null && _dmsService.IsConfigured && !string.IsNullOrWhiteSpace(dto.EmployeeNumber))
        {
            dmsCheckTask = _dmsService.CheckEmployeeExistsInDmsAsync(dto.EmployeeNumber);
        }

        var checkTasks = new List<System.Threading.Tasks.Task>(2);
        if (fomsCheckTask != null) checkTasks.Add(fomsCheckTask);
        if (dmsCheckTask != null) checkTasks.Add(dmsCheckTask);
        if (checkTasks.Count > 0)
        {
            await System.Threading.Tasks.Task.WhenAll(checkTasks);
        }

        if (fomsCheckTask != null)
        {
            var fomsCheck = await fomsCheckTask;
            if (fomsCheck.IsSuccess && fomsCheck.Data)
            {
                return ApiResponseDTO<UserResponseDTO>.Failure(
                    $"Email '{dto.Email}' is already registered to an account in FOMS. Each email must exist only once across Speedex.");
            }
        }

        if (dmsCheckTask != null)
        {
            var dmsCheck = await dmsCheckTask;
            if (dmsCheck.IsSuccess && dmsCheck.Data)
            {
                return ApiResponseDTO<UserResponseDTO>.Failure(
                    $"Employee ID '{dto.EmployeeNumber}' is already registered in DMS.");
            }
        }

        // 5. Validate department if provided
        if (dto.DepartmentId.HasValue)
        {
            var deptExists = await _db.Departments
                .AnyAsync(d => d.Id == dto.DepartmentId.Value && d.IsActive);

            if (!deptExists)
                return ApiResponseDTO<UserResponseDTO>.Failure("Department not found or is inactive");
        }

        // Validate job position if provided
        if (dto.JobPositionId.HasValue)
        {
            var posExists = await _db.JobPositions
                .AnyAsync(jp => jp.Id == dto.JobPositionId.Value && jp.IsActive);

            if (!posExists)
                return ApiResponseDTO<UserResponseDTO>.Failure("Job position not found or is inactive");
        }

        // Resolve STARS Role if specified
        var resolvedRole = dto.Role;
        if (!string.IsNullOrWhiteSpace(dto.StarsRole) && Enum.TryParse<UserRole>(dto.StarsRole, true, out var parsedRole))
        {
            resolvedRole = parsedRole;
        }

        // 6. Create user object
        var user = new User
        {
            EmployeeNumber = dto.EmployeeNumber,
            Email = dto.Email,
            FirstName = dto.FirstName,
            MiddleName = dto.MiddleName,
            LastName = dto.LastName,
            Suffix = dto.Suffix,
            ContactNumber = dto.ContactNumber,
            Role = resolvedRole,
            DepartmentId = dto.DepartmentId,
            JobPositionId = dto.JobPositionId,
            HireDate = dto.HireDate,
            EmploymentStatus = dto.EmploymentStatus ?? "Regular",
            AllowedSystems = string.Join(",", targetSystems),
            DmsRole = targetSystems.Contains("DMS") ? (dto.DmsRole ?? "Encoder") : null,
            DmsAreas = targetSystems.Contains("DMS") ? (dto.DmsAreas != null && dto.DmsAreas.Any() ? string.Join(", ", dto.DmsAreas) : "Manila") : null,
            FomsRole = targetSystems.Contains("FOMS") ? (dto.FomsRole ?? "Accountant") : null,
            IsActive = false,
            IsDeactivated = false,
            IsEmailVerified = false,
            IsPasswordChanged = false,
            CreatedAt = DateTime.UtcNow
        };

        // Internal CSPRNG bootstrap password: it is never emailed. The account stays locked until the
        // employee verifies their mailbox, and only then are real login credentials issued (verify-first).
        var tempPassword = TemporaryPasswordGenerator.Generate();
        var passwordHasher = new PasswordHasher<User>();
        user.PasswordHash = passwordHasher.HashPassword(user, tempPassword);

        var verificationToken = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32))
            .Replace("+", "-")
            .Replace("/", "_")
            .TrimEnd('=');
        user.EmailVerificationToken = TokenHasher.HashToken(verificationToken);
        user.EmailVerificationTokenExpiry = DateTime.UtcNow.AddHours(24);

        _db.Users.Add(user);
        try
        {
            await _db.SaveChangesAsync();
        }
        catch (DbUpdateException ex)
        {
            // Two managers registering the same ID at once: the unique index rejects the second insert
            _db.Entry(user).State = EntityState.Detached;
            _logger.LogWarning(ex, "Registration of {EmployeeNumber} conflicted with a concurrent insert", dto.EmployeeNumber);
            return ApiResponseDTO<UserResponseDTO>.Failure(
                "Employee ID or email was just registered by another request. Refresh the Employee ID and try again.");
        }

        InvalidateSystemDiscovery(user.EmployeeNumber, user.Email);

        // Load related data for response
        if (user.DepartmentId.HasValue) await _db.Entry(user).Reference(u => u.Department).LoadAsync();
        if (user.JobPositionId.HasValue) await _db.Entry(user).Reference(u => u.JobPosition).LoadAsync();

        var baseUrl = !string.IsNullOrWhiteSpace(frontendBaseUrl) ? frontendBaseUrl.TrimEnd('/') : _frontendUrl;
        var verificationUrl = $"{baseUrl}/verify-email";
        var fullName = $"{user.FirstName} {user.MiddleName} {user.LastName} {user.Suffix}".Replace("  ", " ").Trim();

        // Stage 1 of verify-first onboarding: only the verification link is sent. Login credentials are
        // issued by EmailVerificationService.VerifyEmailAsync once mailbox ownership is proven.
        if (_emailBackgroundQueue is not null)
        {
            if (!string.IsNullOrWhiteSpace(user.Email))
            {
                await _emailBackgroundQueue.EnqueueAsync(EmailQueueItem.CreateVerification(user.Email, fullName, verificationToken, verificationUrl));
                if (_emailService.IsConfigured)
                {
                    EmailVerificationService.RecordCooldownForUser(user.Id, user.Email, DateTime.UtcNow);
                }
            }
        }
        else
        {
            await _emailVerificationService.SendVerificationEmailForUserAsync(user.Id, verificationUrl);
        }

        _logger.LogInformation("New user registered: {EmployeeNumber} - {Email} (Systems: {AllowedSystems})", 
            user.EmployeeNumber, user.Email, user.AllowedSystems);

        await _auditLogService.LogAsync(
            null,
            AuditActionType.Create,
            "User",
            user.Id,
            null,
            $"User {fullName} ({user.EmployeeNumber}) registered for systems [{user.AllowedSystems}]",
            "UserManagement");

        // 7. Multi-System Cross-System Provisioning Dispatch
        var notices = new List<string>();
        if (!_emailService.IsConfigured)
        {
            notices.Add("SMTP is not configured; verification email was not delivered.");
        }

        Task<ApiResponseDTO<bool>>? dmsProvisionTask = null;
        Task<ApiResponseDTO<bool>>? fomsProvisionTask = null;

        if (targetSystems.Contains("DMS"))
        {
            dmsProvisionTask = _dmsService.ProvisionEmployeeAsync(
                user.EmployeeNumber,
                fullName,
                dto.DmsRole,
                dto.DmsSystemAccess,
                tempPassword,
                dto.DmsAreas);
        }

        if (targetSystems.Contains("FOMS"))
        {
            fomsProvisionTask = _fomsService.ProvisionUserAsync(
                user.EmployeeNumber,
                user.EmployeeNumber,
                fullName,
                user.Email,
                tempPassword,
                dto.FomsRole,
                user.ContactNumber,
                dto.FomsSalaryRate,
                user.HireDate);
        }

        var provisionTasks = new List<System.Threading.Tasks.Task>(2);
        if (dmsProvisionTask != null) provisionTasks.Add(dmsProvisionTask);
        if (fomsProvisionTask != null) provisionTasks.Add(fomsProvisionTask);
        if (provisionTasks.Count > 0)
        {
            await System.Threading.Tasks.Task.WhenAll(provisionTasks);
        }

        if (dmsProvisionTask != null)
        {
            var dmsRes = await dmsProvisionTask;
            notices.Add(dmsRes.IsSuccess
                ? "DMS provisioned"
                : $"DMS notice: {dmsRes.Message}");
        }

        if (fomsProvisionTask != null)
        {
            var fomsRes = await fomsProvisionTask;
            notices.Add(fomsRes.IsSuccess
                ? "FOMS provisioned"
                : $"FOMS notice: {fomsRes.Message}");
        }

        if (targetSystems.Contains("STARS"))
        {
            notices.Add("STARS provisioned");
        }

        string provisioningNotice = notices.Any() ? $" ({string.Join("; ", notices)})" : string.Empty;
        var response = MapToResponseDTO(user);
        return ApiResponseDTO<UserResponseDTO>.Success(response, $"User registered successfully. Verification email sent.{provisioningNotice}");
    }


    public async Task<ApiResponseDTO<PaginatedResponseDTO<UserResponseDTO>>> GetAllAsync(int pageNumber = 1, int pageSize = 10, string? search = null, string? role = null, Guid? departmentId = null, string? status = null)
    {
        pageNumber = Math.Max(1, pageNumber);
        pageSize = Math.Clamp(pageSize, 1, 100);

        var query = _db.Users
            .AsNoTracking()
            .AsQueryable();

        // Apply filters
        if (!string.IsNullOrWhiteSpace(search))
        {
            var searchLower = search.ToLower();
            query = query.Where(u =>
                u.FirstName.ToLower().Contains(searchLower) ||
                u.LastName.ToLower().Contains(searchLower) ||
                u.Email.ToLower().Contains(searchLower) ||
                u.EmployeeNumber.ToLower().Contains(searchLower));
        }

        if (!string.IsNullOrWhiteSpace(role) && Enum.TryParse<UserRole>(role, true, out var roleEnum))
        {
            query = query.Where(u => u.Role == roleEnum);
        }

        if (departmentId.HasValue)
        {
            query = query.Where(u => u.DepartmentId == departmentId.Value);
        }

        if (!string.IsNullOrWhiteSpace(status))
        {
            if (status.Equals("Active", StringComparison.OrdinalIgnoreCase))
            {
                query = query.Where(u => u.IsActive && !u.IsDeactivated && !u.IsArchived);
            }
            else if (status.Equals("Inactive", StringComparison.OrdinalIgnoreCase))
            {
                query = query.Where(u => !u.IsActive && !u.IsDeactivated && !u.IsArchived);
            }
            else if (status.Equals("Deactivated", StringComparison.OrdinalIgnoreCase))
            {
                query = query.Where(u => u.IsDeactivated && !u.IsArchived);
            }
            else if (status.Equals("Archived", StringComparison.OrdinalIgnoreCase))
            {
                query = query.Where(u => u.IsArchived);
            }
        }

        var totalCount = await query.CountAsync();

        var projectedUsers = await ProjectToScalarAsync(
            query
                .OrderBy(u => u.LastName)
                .ThenBy(u => u.FirstName)
                .Skip((pageNumber - 1) * pageSize)
                .Take(pageSize));

        var response = projectedUsers.Select(MapProjectionToResponseDTO).ToList();

        var paginatedResult = new PaginatedResponseDTO<UserResponseDTO>
        {
            Items = response,
            TotalCount = totalCount,
            PageNumber = pageNumber,
            PageSize = pageSize
        };

        return ApiResponseDTO<PaginatedResponseDTO<UserResponseDTO>>.Success(paginatedResult);
    }

    public async Task<ApiResponseDTO<UserResponseDTO>> GetByIdAsync(Guid id)
    {
        var projected = (await ProjectToScalarAsync(
            _db.Users.AsNoTracking().Where(u => u.Id == id))).FirstOrDefault();

        if (projected is null)
            return ApiResponseDTO<UserResponseDTO>.Failure("User not found");

        return ApiResponseDTO<UserResponseDTO>.Success(MapProjectionToResponseDTO(projected));
    }

    public async Task<ApiResponseDTO<UserResponseDTO>> GetByEmployeeNumberAsync(string employeeNumber)
    {
        var projected = (await ProjectToScalarAsync(
            _db.Users.AsNoTracking().Where(u => u.EmployeeNumber == employeeNumber))).FirstOrDefault();

        if (projected is null)
            return ApiResponseDTO<UserResponseDTO>.Failure("User not found");

        return ApiResponseDTO<UserResponseDTO>.Success(MapProjectionToResponseDTO(projected));
    }

    public async Task<ApiResponseDTO<UserResponseDTO>> UpdateAsync(Guid id, UpdateUserDTO dto, Guid? requestUserId = null, string? frontendBaseUrl = null)
    {
        var user = await _db.Users
            .Include(u => u.Department)
            .Include(u => u.JobPosition)
            .FirstOrDefaultAsync(u => u.Id == id);

        if (user is null)
            return ApiResponseDTO<UserResponseDTO>.Failure("User not found");

        // Check if user is archived or deactivated
        if (user.IsArchived)
            return ApiResponseDTO<UserResponseDTO>.Failure("Cannot update an archived user");

        if (user.IsDeactivated)
            return ApiResponseDTO<UserResponseDTO>.Failure("Cannot update a deactivated user");

        // Check permissions: only Manager or the user themselves can update
        if (!requestUserId.HasValue)
            return ApiResponseDTO<UserResponseDTO>.Failure("Authentication required");

        var requestUser = await _db.Users.FindAsync(requestUserId.Value);
        var isCallerManager = requestUser != null && requestUser.Role == UserRole.Manager;

        if (requestUserId != id && !isCallerManager)
        {
            return ApiResponseDTO<UserResponseDTO>.Failure("You don't have permission to update this user");
        }

        // SEC-01: Mass Assignment Prevention
        // If caller is not a verified Manager, strip administrative privilege fields to prevent self-escalation
        if (!isCallerManager)
        {
            dto.Role = null;
            dto.DepartmentId = null;
            dto.JobPositionId = null;
            dto.TargetSystems = null;
            dto.AllowedSystems = null;
            dto.DmsRole = null;
            dto.DmsAreas = null;
            dto.FomsRole = null;
        }

        // Check email uniqueness if changing
        // Capture old values before mutation (AL-002 step 7)
        var oldFirstName = user.FirstName;
        var oldMiddleName = user.MiddleName ?? string.Empty;
        var oldLastName = user.LastName;
        var oldSuffix = user.Suffix ?? string.Empty;
        var oldContact = user.ContactNumber ?? string.Empty;
        var oldEmail = user.Email;
        var oldAllowedSystems = user.AllowedSystems ?? "STARS";
        var oldRole = user.Role;
        var oldDepartmentId = user.DepartmentId;
        var oldJobPositionId = user.JobPositionId;
        var oldDmsRole = user.DmsRole ?? string.Empty;
        var oldDmsAreas = user.DmsAreas ?? string.Empty;
        var oldFomsRole = user.FomsRole ?? string.Empty;

        // Minimum 1 operational system validation
        if (dto.TargetSystems != null)
        {
            var cleanedSystems = dto.TargetSystems
                .Where(s => !string.IsNullOrWhiteSpace(s))
                .Select(s => s.Trim().ToUpperInvariant())
                .Distinct()
                .ToList();

            if (!cleanedSystems.Any())
            {
                return ApiResponseDTO<UserResponseDTO>.Failure("At least one target operational system must be selected.");
            }
        }

        if (!string.IsNullOrWhiteSpace(dto.Email))
        {
            dto.Email = EmailHelper.AutoCorrectEmail(dto.Email);
        }

        // Verify-before-switch (OWASP ASVS V2.2 / NIST SP 800-63B §6.1.2): a verified Email is never overwritten
        // here. The new address waits in PendingEmail until its single-use token is redeemed, so the user is not
        // locked out and a typo cannot destroy the verified address. Re-submitting the current or the already
        // pending address changes nothing (Resend covers that, under its cooldown).
        var oldPendingEmail = user.PendingEmail ?? string.Empty;
        string? emailChangeToken = null;
        var emailChangePending = false;
        var now = DateTime.UtcNow;
        if (!string.IsNullOrWhiteSpace(dto.Email)
            && !dto.Email.Equals(user.Email, StringComparison.OrdinalIgnoreCase)
            && !dto.Email.Equals(user.PendingEmail, StringComparison.OrdinalIgnoreCase))
        {
            var newEmailLower = dto.Email.ToLower();
            var emailExists = await _db.Users.AnyAsync(u => u.Id != id
                && (u.Email.ToLower() == newEmailLower
                    || (u.PendingEmail != null && u.PendingEmail.ToLower() == newEmailLower)));

            if (emailExists)
                return ApiResponseDTO<UserResponseDTO>.Failure("Email already exists");

            // A fresh token replaces any earlier one, so only the latest request's link works
            emailChangeToken = GenerateVerificationToken();
            user.EmailVerificationToken = TokenHasher.HashToken(emailChangeToken);
            user.EmailVerificationTokenExpiry = now.AddHours(24);

            if (user.IsEmailVerified)
            {
                emailChangePending = true;
                user.PendingEmail = dto.Email;
                user.PendingEmailRequestedAt = now;
            }
            else
            {
                // Not verified yet (onboarding typo fix): nothing verified to protect, so correct Email directly
                user.Email = dto.Email;
                user.PendingEmail = null;
                user.PendingEmailRequestedAt = null;
            }
        }

        // Update profile fields
        if (!string.IsNullOrWhiteSpace(dto.FirstName))
            user.FirstName = dto.FirstName;

        if (dto.MiddleName != null)
            user.MiddleName = dto.MiddleName;

        if (!string.IsNullOrWhiteSpace(dto.LastName))
            user.LastName = dto.LastName;

        if (dto.Suffix != null)
            user.Suffix = dto.Suffix;

        if (dto.ContactNumber != null)
            user.ContactNumber = dto.ContactNumber;

        if (dto.HireDate.HasValue)
            user.HireDate = dto.HireDate;

        if (dto.EmploymentStatus != null)
            user.EmploymentStatus = dto.EmploymentStatus;

        // Resolve Target Systems
        List<string> targetSystems;
        if (dto.TargetSystems != null && dto.TargetSystems.Any())
        {
            targetSystems = dto.TargetSystems.Select(s => s.Trim().ToUpperInvariant()).Distinct().ToList();
            user.AllowedSystems = string.Join(",", targetSystems);
        }
        else if (!string.IsNullOrWhiteSpace(dto.AllowedSystems))
        {
            targetSystems = dto.AllowedSystems.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Select(s => s.ToUpperInvariant()).Distinct().ToList();
            user.AllowedSystems = string.Join(",", targetSystems);
        }
        else
        {
            targetSystems = (user.AllowedSystems ?? "STARS").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Select(s => s.ToUpperInvariant()).Distinct().ToList();
        }

        // Update STARS department, position, and role if specified
        if (dto.Role.HasValue)
            user.Role = dto.Role.Value;

        if (dto.DepartmentId.HasValue)
            user.DepartmentId = dto.DepartmentId.Value;

        if (dto.JobPositionId.HasValue)
            user.JobPositionId = dto.JobPositionId.Value;

        // Update multi-system role assignments
        if (dto.DmsRole != null)
            user.DmsRole = dto.DmsRole;

        if (dto.DmsAreas != null)
            user.DmsAreas = string.Join(", ", dto.DmsAreas.Where(a => !string.IsNullOrWhiteSpace(a)));

        if (dto.FomsRole != null)
            user.FomsRole = dto.FomsRole;

        user.UpdatedAt = now;

        try
        {
            await _db.SaveChangesAsync();
        }
        catch (DbUpdateConcurrencyException)
        {
            // EmailVerificationToken is a concurrency token: a link was redeemed while this update ran
            return ApiResponseDTO<UserResponseDTO>.Failure("This account was changed by another request. Reload and try again.");
        }

        InvalidateSystemDiscovery(user.EmployeeNumber, user.Username, oldEmail, user.Email);

        var fullName = $"{user.FirstName} {user.MiddleName} {user.LastName} {user.Suffix}".Replace("  ", " ").Trim();

        if (emailChangeToken is not null)
        {
            var initiatedBy = requestUserId == id || requestUser is null
                ? "You (profile update)"
                : $"Your Manager ({$"{requestUser.FirstName} {requestUser.LastName}".Trim()})";
            await DispatchEmailChangeEmailsAsync(
                user, fullName, oldEmail, emailChangePending, emailChangeToken, frontendBaseUrl, initiatedBy, now);
        }

        // Multi-System Safe Cross-System Dispatch (Floating record / audit trail preservation)
        if (_dmsService != null && _dmsService.IsConfigured)
        {
            try
            {
                if (targetSystems.Contains("DMS"))
                {
                    var dmsAreasList = !string.IsNullOrWhiteSpace(user.DmsAreas)
                        ? user.DmsAreas.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList()
                        : new List<string> { "Manila" };

                    await _dmsService.ProvisionEmployeeAsync(
                        user.EmployeeNumber,
                        fullName,
                        user.DmsRole ?? "Encoder",
                        null,
                        null,
                        dmsAreasList,
                        status: "Active");
                }
                else if (oldAllowedSystems.Contains("DMS") && !targetSystems.Contains("DMS"))
                {
                    // DMS access removed: Set Status to Locked, NEVER hard delete to preserve historical deliveries
                    await _dmsService.ProvisionEmployeeAsync(
                        user.EmployeeNumber,
                        fullName,
                        user.DmsRole ?? "Encoder",
                        null,
                        null,
                        new List<string>(),
                        status: "Locked");
                }
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed to sync DMS status for user {EmployeeNumber}", user.EmployeeNumber);
            }
        }

        if (_fomsService != null && _fomsService.IsConfigured)
        {
            try
            {
                if (targetSystems.Contains("FOMS"))
                {
                    await _fomsService.ProvisionUserAsync(
                        user.EmployeeNumber,
                        user.EmployeeNumber,
                        fullName,
                        user.Email,
                        null,
                        user.FomsRole ?? "Accountant",
                        user.ContactNumber,
                        null,
                        user.HireDate,
                        status: "Active");
                }
                else if (oldAllowedSystems.Contains("FOMS") && !targetSystems.Contains("FOMS"))
                {
                    // FOMS access removed: Set Status to Inactive, NEVER hard delete to preserve historical accounting logs
                    await _fomsService.ProvisionUserAsync(
                        user.EmployeeNumber,
                        user.EmployeeNumber,
                        fullName,
                        user.Email,
                        null,
                        user.FomsRole ?? "Accountant",
                        user.ContactNumber,
                        null,
                        user.HireDate,
                        status: "Inactive");
                }
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed to sync FOMS status for user {EmployeeNumber}", user.EmployeeNumber);
            }
        }

        // AL-002 step 7: capture Old Value and New Value for the changed fields
        var oldParts = new List<string>();
        var newParts = new List<string>();
        void Track(string field, string oldVal, string newVal)
        {
            if (oldVal != newVal)
            {
                oldParts.Add($"\"{field}\":\"{oldVal}\"");
                newParts.Add($"\"{field}\":\"{newVal}\"");
            }
        }
        Track("FirstName", oldFirstName, user.FirstName);
        Track("MiddleName", oldMiddleName, user.MiddleName ?? string.Empty);
        Track("LastName", oldLastName, user.LastName);
        Track("Suffix", oldSuffix, user.Suffix ?? string.Empty);
        Track("ContactNumber", oldContact, user.ContactNumber ?? string.Empty);
        Track("Email", oldEmail, user.Email);
        Track("PendingEmail", oldPendingEmail, user.PendingEmail ?? string.Empty);
        Track("AllowedSystems", oldAllowedSystems, user.AllowedSystems ?? "STARS");
        Track("Role", oldRole.ToString(), user.Role.ToString());
        Track("DmsRole", oldDmsRole, user.DmsRole ?? string.Empty);
        Track("DmsAreas", oldDmsAreas, user.DmsAreas ?? string.Empty);
        Track("FomsRole", oldFomsRole, user.FomsRole ?? string.Empty);

        await _auditLogService.LogAsync(
            requestUserId,
            AuditActionType.Update,
            "User",
            user.Id,
            null,
            emailChangePending
                ? $"User {fullName} ({user.EmployeeNumber}) profile updated; email change {oldEmail} -> {user.PendingEmail} pending verification"
                : $"User {fullName} ({user.EmployeeNumber}) profile and system access updated",
            "UserManagement",
            oldValue: oldParts.Count > 0 ? "{" + string.Join(",", oldParts) + "}" : null,
            newValue: newParts.Count > 0 ? "{" + string.Join(",", newParts) + "}" : null);

        var response = MapToResponseDTO(user);
        var message = emailChangeToken is null
            ? "User updated successfully"
            : emailChangePending
                ? $"User updated successfully. A verification link was sent to {user.PendingEmail}. Notifications stay on {user.Email} until the new address is verified."
                : $"User updated successfully. A verification link was sent to {user.Email}.";
        return ApiResponseDTO<UserResponseDTO>.Success(response, message);
    }

    public async Task<ApiResponseDTO<bool>> CancelPendingEmailAsync(Guid id, Guid? requestUserId)
    {
        if (!requestUserId.HasValue)
            return ApiResponseDTO<bool>.Failure("Authentication required");

        var user = await _db.Users.FirstOrDefaultAsync(u => u.Id == id);
        if (user is null)
            return ApiResponseDTO<bool>.Failure("User not found");

        if (requestUserId.Value != id
            && !await _db.Users.AnyAsync(u => u.Id == requestUserId.Value && u.Role == UserRole.Manager))
            return ApiResponseDTO<bool>.Failure("You don't have permission to cancel this email change");

        if (string.IsNullOrWhiteSpace(user.PendingEmail))
            return ApiResponseDTO<bool>.Failure("There is no pending email change to cancel");

        var cancelledEmail = user.PendingEmail;
        user.PendingEmail = null;
        user.PendingEmailRequestedAt = null;
        user.EmailVerificationToken = null; // the emailed link stops working
        user.EmailVerificationTokenExpiry = null;
        user.UpdatedAt = DateTime.UtcNow;

        try
        {
            await _db.SaveChangesAsync();
        }
        catch (DbUpdateConcurrencyException)
        {
            return ApiResponseDTO<bool>.Failure("The email change was already completed or cancelled. Reload and try again.");
        }

        await _auditLogService.LogAsync(
            requestUserId, AuditActionType.Update, "User", user.Id, null,
            $"Pending email change to {cancelledEmail} CANCELLED for {user.FirstName} {user.LastName} ({user.EmployeeNumber}); {user.Email} remains active",
            "UserManagement",
            oldValue: $"{{\"PendingEmail\":\"{cancelledEmail}\"}}",
            newValue: "{\"PendingEmail\":\"\"}");

        return ApiResponseDTO<bool>.Success(true, $"Email change cancelled. {user.Email} remains the active email address.");
    }

    private static string GenerateVerificationToken() =>
        Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).Replace("+", "-").Replace("/", "_").TrimEnd('=');

    /// <summary>
    /// Queues the email change messages without blocking the request on SMTP: the confirmation link goes only
    /// to the address being proven and, for a verified account, a security alert goes to the current address.
    /// </summary>
    private async System.Threading.Tasks.Task DispatchEmailChangeEmailsAsync(
        User user, string fullName, string oldEmail, bool pending, string token, string? frontendBaseUrl, string initiatedBy, DateTime now)
    {
        var baseUrl = !string.IsNullOrWhiteSpace(frontendBaseUrl) ? frontendBaseUrl.TrimEnd('/') : _frontendUrl;
        var verificationUrl = $"{baseUrl}/verify-email";
        var targetEmail = pending ? user.PendingEmail! : user.Email;

        try
        {
            if (_emailBackgroundQueue is not null)
            {
                await _emailBackgroundQueue.EnqueueAsync(pending
                    ? EmailQueueItem.CreateEmailChangeVerification(targetEmail, fullName, token, verificationUrl)
                    : EmailQueueItem.CreateVerification(targetEmail, fullName, token, verificationUrl));
                if (pending)
                    await _emailBackgroundQueue.EnqueueAsync(EmailQueueItem.CreateEmailChangeSecurityAlert(
                        oldEmail, fullName, targetEmail, initiatedBy, completed: false, now));
            }
            else
            {
                if (pending)
                {
                    await _emailService.SendEmailChangeVerificationAsync(targetEmail, fullName, token, verificationUrl);
                    await _emailService.SendEmailChangeSecurityAlertAsync(oldEmail, fullName, targetEmail, initiatedBy, false, now);
                }
                else
                {
                    await _emailService.SendEmailVerificationAsync(targetEmail, fullName, token, verificationUrl);
                }
            }

            if (_emailService.IsConfigured)
                EmailVerificationService.RecordCooldownForUser(user.Id, targetEmail, now);
        }
        catch (Exception ex)
        {
            // The change is saved; the user or a Manager can resend the link
            _logger.LogWarning(ex, "Failed to dispatch email change messages for user {UserId}", user.Id);
        }
    }

    public async Task<ApiResponseDTO<bool>> DeactivateAsync(Guid id, Guid? requestUserId = null)
    {
        var user = await _db.Users.FindAsync(id);

        if (user is null)
            return ApiResponseDTO<bool>.Failure("User not found");

        if (user.IsArchived)
            return ApiResponseDTO<bool>.Failure("Cannot deactivate an archived user");

        if (user.IsDeactivated)
            return ApiResponseDTO<bool>.Failure("User is already deactivated");

        if (requestUserId.HasValue && requestUserId.Value == id)
            return ApiResponseDTO<bool>.Failure("You cannot deactivate your own account");

        // Soft deactivate (reversible; keep IsArchived = false)
        user.IsArchived = false;
        user.IsDeactivated = true;
        user.IsActive = false;
        // Invalidate active session and refresh token (SEC-20)
        var now = DateTime.UtcNow;
        user.RefreshToken = null;
        user.RefreshTokenExpiry = null;
        user.LastActivityAt = null;
        user.ActiveSessionId = null;
        user.UpdatedAt = now;
        await RevokeUserSessionsAndPendingChallengesAsync(user.Id, "AccountDeactivated", now);

        await _db.SaveChangesAsync();
        _sessionStateCache?.Invalidate(user.Id);
        InvalidateSystemDiscovery(user.EmployeeNumber, user.Username, user.Email);
        _sessionStateCache?.BumpSessionsVersion(user.Id);

        var fullName = $"{user.FirstName} {user.MiddleName} {user.LastName} {user.Suffix}".Replace("  ", " ").Trim();

        _logger.LogInformation("User deactivated: {EmployeeNumber}", user.EmployeeNumber);

        // Sync Deactivated status to companion systems in parallel if configured
        await SyncCompanionSystemsStatusAsync(
            user,
            fullName,
            dmsStatus: "Deactivated",
            fomsStatus: "Inactive",
            dmsAreasList: null,
            checkAllowedSystems: false,
            logSuffix: string.Empty);

        await _auditLogService.LogAsync(
            requestUserId,
            AuditActionType.Update,
            "User",
            user.Id,
            null,
            $"User {fullName} ({user.EmployeeNumber}) deactivated",
            "UserManagement",
            oldValue: "{\"IsDeactivated\":\"false\",\"IsActive\":\"true\"}",
            newValue: "{\"IsDeactivated\":\"true\",\"IsActive\":\"false\"}");

        return ApiResponseDTO<bool>.Success(true, "User deactivated successfully. Historical data preserved.");
    }

    public async Task<ApiResponseDTO<bool>> ActivateAsync(Guid id, Guid? requestUserId = null)
    {
        
        var user = await _db.Users.FindAsync(id);

        if (user is null)
            return ApiResponseDTO<bool>.Failure("User not found");

        if (user.IsArchived)
            return ApiResponseDTO<bool>.Failure("Cannot activate an archived user");
        
        if (user.IsActive && !user.IsDeactivated)
            return ApiResponseDTO<bool>.Failure("User is already active");

        if (requestUserId.HasValue && requestUserId.Value == id)
            return ApiResponseDTO<bool>.Failure("You cannot activate your own account");

        // Reactivate
        user.IsDeactivated = false;
        user.IsActive = true;
        // Clears both a legacy 3-attempt auto-lockout and any temporary progressive lockout
        ClearLoginLockoutState(user);
        // A Manager unlock also clears any email OTP MFA lockout
        user.MfaConsecutiveFailedAttempts = 0;
        user.MfaLockedUntil = null;
        user.UpdatedAt = DateTime.UtcNow;

        await _db.SaveChangesAsync();
        _sessionStateCache?.Invalidate(user.Id);
        InvalidateSystemDiscovery(user.EmployeeNumber, user.Username, user.Email);
        _loginLockoutCache?.Invalidate(user.Id);

        var fullName = $"{user.FirstName} {user.MiddleName} {user.LastName} {user.Suffix}".Replace("  ", " ").Trim();

        _logger.LogInformation("User activated: {EmployeeNumber}", user.EmployeeNumber);

        var allowedSystems = (user.AllowedSystems ?? "STARS")
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(s => s.ToUpperInvariant())
            .ToList();

        // Sync Active status to companion systems if the user is authorized for them
        var dmsAreasList = !string.IsNullOrWhiteSpace(user.DmsAreas)
            ? user.DmsAreas.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList()
            : new List<string> { "Manila" };

        await SyncCompanionSystemsStatusAsync(
            user,
            fullName,
            dmsStatus: "Active",
            fomsStatus: "Active",
            dmsAreasList: dmsAreasList,
            checkAllowedSystems: true,
            logSuffix: string.Empty);

        await _auditLogService.LogAsync(
            requestUserId,
            AuditActionType.Update,
            "User",
            user.Id,
            null,
            $"User {fullName} ({user.EmployeeNumber}) activated",
            "UserManagement",
            oldValue: "{\"IsDeactivated\":\"true\",\"IsActive\":\"false\"}",
            newValue: "{\"IsDeactivated\":\"false\",\"IsActive\":\"true\"}");

        return ApiResponseDTO<bool>.Success(true, "User activated successfully");
    }

    /// <summary>
    /// Manager early unlock (PCI DSS v4.0 Req 8.3.4): ends a temporary login lockout and any MFA lockout
    /// at once. It does not reactivate a deactivated account; ActivateAsync does that, with companion sync.
    /// </summary>
    public async Task<ApiResponseDTO<bool>> UnlockAsync(Guid id, Guid? requestUserId = null)
    {
        var user = await _db.Users.FindAsync(id);

        if (user is null)
            return ApiResponseDTO<bool>.Failure("User not found");

        if (user.IsArchived)
            return ApiResponseDTO<bool>.Failure("Cannot unlock an archived user");

        if (user.IsDeactivated)
            return ApiResponseDTO<bool>.Failure("User is deactivated. Activate the account to restore access.");

        var oldLockoutTier = user.LockoutTier;
        var oldLockoutEndUtc = user.LockoutEndUtc;

        ClearLoginLockoutState(user);
        user.MfaConsecutiveFailedAttempts = 0;
        user.MfaLockedUntil = null;
        user.UpdatedAt = DateTime.UtcNow;

        var fullName = $"{user.FirstName} {user.MiddleName} {user.LastName} {user.Suffix}".Replace("  ", " ").Trim();

        _auditLogService.StageLog(
            requestUserId,
            AuditActionType.Update,
            "User",
            user.Id,
            null,
            $"Login lockout cleared for {fullName} ({user.EmployeeNumber}) by Manager early unlock",
            "UserManagement",
            oldValue: $"{{\"LockoutTier\":\"{oldLockoutTier}\",\"LockoutEndUtc\":\"{oldLockoutEndUtc?.ToString("O")}\"}}",
            newValue: "{\"LockoutTier\":\"0\",\"LockoutEndUtc\":\"\"}");

        await _db.SaveChangesAsync();
        // After the save, so a concurrent login cannot re-warm the cache from the old row
        _loginLockoutCache?.Invalidate(user.Id);

        _logger.LogInformation("User login lockout cleared: {EmployeeNumber}", user.EmployeeNumber);

        return ApiResponseDTO<bool>.Success(true, "User account unlocked successfully.");
    }

    private static void ClearLoginLockoutState(User user)
    {
        user.FailedLoginAttempts = 0;
        user.LockoutTier = 0;
        user.LockedOutAt = null;
        user.LockoutEndUtc = null;
        user.LockoutReason = null;
        user.LastFailedLoginAt = null;
    }

    public async Task<ApiResponseDTO<bool>> ArchiveAsync(Guid id, Guid? requestUserId = null)
    {
        var user = await _db.Users.FindAsync(id);

        if (user is null)
            return ApiResponseDTO<bool>.Failure("User not found");

        if (user.IsArchived)
            return ApiResponseDTO<bool>.Failure("User is already archived");

        if (requestUserId.HasValue && requestUserId.Value == id)
            return ApiResponseDTO<bool>.Failure("You cannot archive your own account");

        // Read-only terminal archive state
        user.IsArchived = true;
        user.ArchivedAt = DateTime.UtcNow;
        user.IsDeactivated = true;
        user.IsActive = false;
        // Invalidate active session and refresh token (SEC-20)
        var now = DateTime.UtcNow;
        user.RefreshToken = null;
        user.RefreshTokenExpiry = null;
        user.LastActivityAt = null;
        user.ActiveSessionId = null;
        user.UpdatedAt = now;
        await RevokeUserSessionsAndPendingChallengesAsync(user.Id, "AccountDeactivated", now);

        await _db.SaveChangesAsync();
        _sessionStateCache?.Invalidate(user.Id);
        InvalidateSystemDiscovery(user.EmployeeNumber, user.Username, user.Email);
        _sessionStateCache?.BumpSessionsVersion(user.Id);

        var fullName = $"{user.FirstName} {user.MiddleName} {user.LastName} {user.Suffix}".Replace("  ", " ").Trim();

        _logger.LogInformation("User archived: {EmployeeNumber}", user.EmployeeNumber);

        // Sync Deactivated/Inactive status to companion systems if configured
        await SyncCompanionSystemsStatusAsync(
            user,
            fullName,
            dmsStatus: "Deactivated",
            fomsStatus: "Inactive",
            dmsAreasList: null,
            checkAllowedSystems: false,
            logSuffix: "archived ");

        await _auditLogService.LogAsync(
            requestUserId,
            AuditActionType.Update,
            "User",
            user.Id,
            null,
            $"User {fullName} ({user.EmployeeNumber}) archived",
            "UserManagement",
            oldValue: "{\"IsArchived\":\"false\"}",
            newValue: "{\"IsArchived\":\"true\",\"IsDeactivated\":\"true\",\"IsActive\":\"false\"}");

        return ApiResponseDTO<bool>.Success(true, "User archived successfully. Historical data preserved in read-only state.");
    }

    public async Task<ApiResponseDTO<bool>> ResendLoginCredentialsAsync(Guid userId, Guid? requestUserId = null)
    {
        var user = await _db.Users.FindAsync(userId);
        if (user is null || user.IsArchived || user.IsDeactivated)
            return ApiResponseDTO<bool>.Failure("User not found, deactivated, or archived.");

        if (string.IsNullOrWhiteSpace(user.Email))
            return ApiResponseDTO<bool>.Failure("User does not have an email address.");

        // Verify-first: credentials are never sent to a mailbox whose ownership is unproven
        if (!user.IsEmailVerified)
            return ApiResponseDTO<bool>.Failure("Cannot send login credentials to an unverified account. Please send a verification email first — login credentials are sent automatically once verified.");

        var now = DateTime.UtcNow;
        if (_resendCredentialsCooldowns.TryGetValue(user.Id, out var lastSent))
        {
            var elapsed = (now - lastSent).TotalSeconds;
            if (elapsed < 60)
            {
                var remaining = Math.Max(1, (int)Math.Ceiling(60 - elapsed));
                return ApiResponseDTO<bool>.Failure($"Please wait {remaining} second(s) before resending credentials.");
            }
        }

        var tempPassword = TemporaryPasswordGenerator.Generate();
        var passwordHasher = new PasswordHasher<User>();
        user.PasswordHash = passwordHasher.HashPassword(user, tempPassword);
        user.IsPasswordChanged = false;
        user.TempPasswordExpiresAtUtc = now.Add(TemporaryPasswordGenerator.Lifetime);
        user.RefreshToken = null;
        user.RefreshTokenExpiry = null;
        ClearLoginLockoutState(user);
        user.UpdatedAt = now;

        await _db.SaveChangesAsync();
        _sessionStateCache?.Invalidate(user.Id);
        _loginLockoutCache?.Invalidate(user.Id);

        var fullName = $"{user.FirstName} {user.MiddleName} {user.LastName} {user.Suffix}".Replace("  ", " ").Trim();
        if (string.IsNullOrWhiteSpace(fullName)) fullName = user.EmployeeNumber;

        await CompanionPasswordSync.SyncTemporaryPasswordAsync(user, fullName, tempPassword, _dmsService, _fomsService, _logger);

        if (_emailBackgroundQueue is not null)
        {
            await _emailBackgroundQueue.EnqueueAsync(EmailQueueItem.CreateWelcome(user.Email, fullName, user.EmployeeNumber, tempPassword));
        }
        else
        {
            await _emailService.SendWelcomeEmailAsync(user.Email, fullName, user.EmployeeNumber, tempPassword);
        }

        if (_emailService.IsConfigured)
        {
            _resendCredentialsCooldowns[user.Id] = now;
        }

        await _auditLogService.LogAsync(
            requestUserId,
            AuditActionType.Update,
            "User",
            user.Id,
            null,
            $"Temporary login credentials regenerated and resent for {fullName} ({user.EmployeeNumber})",
            "UserManagement");

        _logger.LogInformation("Temporary login credentials regenerated and queued for user {UserId} ({EmployeeNumber})", user.Id, user.EmployeeNumber);

        var message = _emailService.IsConfigured
            ? "Temporary login credentials have been sent."
            : "Temporary login credentials regenerated, but SMTP is not configured so email was not delivered.";

        return ApiResponseDTO<bool>.Success(true, message);
    }

    public async Task<ApiResponseDTO<string>> GenerateEmployeeNumberAsync(string? prefix = EmployeeNumberHelper.DefaultPrefix)
    {
        if (!EmployeeNumberHelper.TryNormalizePrefix(prefix, out var normalizedPrefix))
            return ApiResponseDTO<string>.Failure("Prefix must be exactly 3 letters (A-Z).");

        // Prefix-filtered index range scan. Archived and deactivated rows are included so a retired ID
        // is never handed out again; the lower-case variant covers rows stored before IDs were canonicalized.
        var upperPrefix = normalizedPrefix + "-";
        var lowerPrefix = upperPrefix.ToLowerInvariant();
        var existing = await _db.Users
            .AsNoTracking()
            .Where(u => u.EmployeeNumber.StartsWith(upperPrefix) || u.EmployeeNumber.StartsWith(lowerPrefix))
            .Select(u => u.EmployeeNumber)
            .ToListAsync();

        var maxSequence = 0;
        foreach (var employeeNumber in existing)
        {
            if (EmployeeNumberHelper.TryParsePrefixSequence(employeeNumber, normalizedPrefix, out var sequence)
                && sequence > maxSequence)
            {
                maxSequence = sequence;
            }
        }

        // 1-based monotonic: MGR-001 for a new prefix, never MGR-000
        return ApiResponseDTO<string>.Success(EmployeeNumberHelper.Format(normalizedPrefix, Math.Max(1, maxSequence + 1)));
    }

    /// <summary>Drops cached system-discovery results for every login identifier of the user.</summary>
    private void InvalidateSystemDiscovery(params string?[] identifiers) =>
        _systemDiscoveryCache?.Invalidate(identifiers);

    private async System.Threading.Tasks.Task SyncCompanionSystemsStatusAsync(
        User user,
        string fullName,
        string dmsStatus,
        string fomsStatus,
        List<string>? dmsAreasList,
        bool checkAllowedSystems,
        string logSuffix)
    {
        var allowedSystems = checkAllowedSystems
            ? (user.AllowedSystems ?? "STARS")
                .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .ToHashSet(StringComparer.OrdinalIgnoreCase)
            : null;

        var tasks = new List<System.Threading.Tasks.Task>(2);

        if ((!checkAllowedSystems || allowedSystems!.Contains("DMS")) && _dmsService != null && _dmsService.IsConfigured)
        {
            tasks.Add(System.Threading.Tasks.Task.Run(async () =>
            {
                try
                {
                    await _dmsService.ProvisionEmployeeAsync(
                        user.EmployeeNumber,
                        fullName,
                        user.DmsRole ?? "Encoder",
                        null,
                        null,
                        dmsAreasList,
                        status: dmsStatus);
                    _logger.LogInformation("Synchronized {Status} status to DMS for {LogSuffix}employee {EmployeeNumber}", dmsStatus, logSuffix, user.EmployeeNumber);
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "Failed to sync {Status} status to DMS for {LogSuffix}user {EmployeeNumber}", dmsStatus, logSuffix, user.EmployeeNumber);
                }
            }));
        }

        if ((!checkAllowedSystems || allowedSystems!.Contains("FOMS")) && _fomsService != null && _fomsService.IsConfigured)
        {
            tasks.Add(System.Threading.Tasks.Task.Run(async () =>
            {
                try
                {
                    await _fomsService.ProvisionUserAsync(
                        user.EmployeeNumber,
                        user.EmployeeNumber,
                        fullName,
                        user.Email,
                        null,
                        user.FomsRole ?? "Accountant",
                        user.ContactNumber,
                        null,
                        user.HireDate,
                        status: fomsStatus);
                    _logger.LogInformation("Synchronized {Status} status to FOMS for {LogSuffix}employee {EmployeeNumber}", fomsStatus, logSuffix, user.EmployeeNumber);
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "Failed to sync {Status} status to FOMS for {LogSuffix}user {EmployeeNumber}", fomsStatus, logSuffix, user.EmployeeNumber);
                }
            }));
        }

        if (tasks.Count > 0)
        {
            await System.Threading.Tasks.Task.WhenAll(tasks);
        }
    }

    private sealed class UserScalarProjection
    {
        public Guid Id { get; init; }
        public string EmployeeNumber { get; init; } = string.Empty;
        public string Username { get; init; } = string.Empty;
        public string Email { get; init; } = string.Empty;
        public string FirstName { get; init; } = string.Empty;
        public string? MiddleName { get; init; }
        public string LastName { get; init; } = string.Empty;
        public string? Suffix { get; init; }
        public string? ContactNumber { get; init; }
        public UserRole Role { get; init; }
        public Guid? DepartmentId { get; init; }
        public string? DepartmentName { get; init; }
        public Guid? JobPositionId { get; init; }
        public string? JobPositionName { get; init; }
        public bool IsActive { get; init; }
        public bool IsDeactivated { get; init; }
        public int FailedLoginAttempts { get; init; }
        public DateTime? LockedOutAt { get; init; }
        public string? LockoutReason { get; init; }
        public DateTime? LockoutEndUtc { get; init; }
        public int LockoutTier { get; init; }
        public bool IsArchived { get; init; }
        public DateTime? ArchivedAt { get; init; }
        public bool IsEmailVerified { get; init; }
        public string? PendingEmail { get; init; }
        public DateTime? PendingEmailRequestedAt { get; init; }
        public bool IsPasswordChanged { get; init; }
        public DateTime? HireDate { get; init; }
        public string? EmploymentStatus { get; init; }
        public DateTime CreatedAt { get; init; }
        public DateTime? LastActivityAt { get; init; }
        public string? AllowedSystems { get; init; }
        public string? DmsRole { get; init; }
        public string? DmsAreas { get; init; }
        public string? FomsRole { get; init; }
    }

    private static Task<List<UserScalarProjection>> ProjectToScalarAsync(IQueryable<User> query)
    {
        return query.Select(u => new UserScalarProjection
        {
            Id = u.Id,
            EmployeeNumber = u.EmployeeNumber,
            Username = u.Username,
            Email = u.Email,
            FirstName = u.FirstName,
            MiddleName = u.MiddleName,
            LastName = u.LastName,
            Suffix = u.Suffix,
            ContactNumber = u.ContactNumber,
            Role = u.Role,
            DepartmentId = u.DepartmentId,
            DepartmentName = u.Department != null ? u.Department.Name : null,
            JobPositionId = u.JobPositionId,
            JobPositionName = u.JobPosition != null ? u.JobPosition.Name : null,
            IsActive = u.IsActive,
            IsDeactivated = u.IsDeactivated,
            FailedLoginAttempts = u.FailedLoginAttempts,
            LockedOutAt = u.LockedOutAt,
            LockoutReason = u.LockoutReason,
            LockoutEndUtc = u.LockoutEndUtc,
            LockoutTier = u.LockoutTier,
            IsArchived = u.IsArchived,
            ArchivedAt = u.ArchivedAt,
            IsEmailVerified = u.IsEmailVerified,
            PendingEmail = u.PendingEmail,
            PendingEmailRequestedAt = u.PendingEmailRequestedAt,
            IsPasswordChanged = u.IsPasswordChanged,
            HireDate = u.HireDate,
            EmploymentStatus = u.EmploymentStatus,
            CreatedAt = u.CreatedAt,
            LastActivityAt = u.LastActivityAt,
            AllowedSystems = u.AllowedSystems,
            DmsRole = u.DmsRole,
            DmsAreas = u.DmsAreas,
            FomsRole = u.FomsRole
        }).ToListAsync();
    }

    private static UserResponseDTO MapProjectionToResponseDTO(UserScalarProjection u)
    {
        return new UserResponseDTO
        {
            Id = u.Id,
            EmployeeNumber = u.EmployeeNumber,
            Username = u.Username,
            Email = u.Email,
            FirstName = u.FirstName,
            MiddleName = u.MiddleName,
            LastName = u.LastName,
            Suffix = u.Suffix,
            ContactNumber = u.ContactNumber,
            Role = u.Role,
            DepartmentId = u.DepartmentId,
            DepartmentName = u.DepartmentName,
            JobPositionId = u.JobPositionId,
            JobPositionName = u.JobPositionName,
            IsActive = u.IsActive,
            IsDeactivated = u.IsDeactivated,
            FailedLoginAttempts = u.FailedLoginAttempts,
            LockedOutAt = u.LockedOutAt,
            LockoutReason = u.LockoutReason,
            LockoutEndUtc = u.LockoutEndUtc,
            LockoutTier = u.LockoutTier,
            IsArchived = u.IsArchived,
            ArchivedAt = u.ArchivedAt,
            AccountStatus = u.IsArchived
                ? "Archived"
                : (u.IsDeactivated ? "Deactivated" : (u.IsActive ? "Active" : "Inactive")),
            IsEmailVerified = u.IsEmailVerified,
            PendingEmail = u.PendingEmail,
            PendingEmailRequestedAt = u.PendingEmailRequestedAt,
            IsPasswordChanged = u.IsPasswordChanged,
            HireDate = u.HireDate,
            EmploymentStatus = u.EmploymentStatus,
            CreatedAt = u.CreatedAt,
            FullName = $"{u.FirstName} {u.MiddleName} {u.LastName} {u.Suffix}"
                .Replace("  ", " ").Trim(),
            PresenceStatus = u.LastActivityAt.HasValue
                && (DateTime.UtcNow - u.LastActivityAt.Value).TotalMinutes <= 15
                ? "Online"
                : "Offline",
            AllowedSystems = u.AllowedSystems ?? "STARS",
            DmsRole = u.DmsRole ?? ((u.AllowedSystems != null && u.AllowedSystems.Contains("DMS")) ? "Encoder" : null),
            DmsAreas = !string.IsNullOrWhiteSpace(u.DmsAreas)
                ? u.DmsAreas.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList()
                : ((u.AllowedSystems != null && u.AllowedSystems.Contains("DMS")) ? new List<string> { "Manila" } : null),
            FomsRole = u.FomsRole ?? ((u.AllowedSystems != null && u.AllowedSystems.Contains("FOMS")) ? "Accountant" : null)
        };
    }

    private UserResponseDTO MapToResponseDTO(User user)
    {
        return new UserResponseDTO
        {
            Id = user.Id,
            EmployeeNumber = user.EmployeeNumber,
            Username = user.Username,
            Email = user.Email,
            FirstName = user.FirstName,
            MiddleName = user.MiddleName,
            LastName = user.LastName,
            Suffix = user.Suffix,
            ContactNumber = user.ContactNumber,
            Role = user.Role,
            DepartmentId = user.DepartmentId,
            DepartmentName = user.Department?.Name,
            JobPositionId = user.JobPositionId,
            JobPositionName = user.JobPosition?.Name,
            IsActive = user.IsActive,
            IsDeactivated = user.IsDeactivated,
            FailedLoginAttempts = user.FailedLoginAttempts,
            LockedOutAt = user.LockedOutAt,
            LockoutReason = user.LockoutReason,
            LockoutEndUtc = user.LockoutEndUtc,
            LockoutTier = user.LockoutTier,
            IsArchived = user.IsArchived,
            ArchivedAt = user.ArchivedAt,
            AccountStatus = user.IsArchived
                ? "Archived"
                : (user.IsDeactivated ? "Deactivated" : (user.IsActive ? "Active" : "Inactive")),
            IsEmailVerified = user.IsEmailVerified,
            PendingEmail = user.PendingEmail,
            PendingEmailRequestedAt = user.PendingEmailRequestedAt,
            IsPasswordChanged = user.IsPasswordChanged,
            HireDate = user.HireDate,
            EmploymentStatus = user.EmploymentStatus,
            CreatedAt = user.CreatedAt,
            FullName = $"{user.FirstName} {user.MiddleName} {user.LastName} {user.Suffix}"
                .Replace("  ", " ").Trim(),
            // Online while the user has an active session (LastActivityAt kept fresh
            // by requests/heartbeat); Offline after logout or session timeout.
            PresenceStatus = user.LastActivityAt.HasValue
                && (DateTime.UtcNow - user.LastActivityAt.Value).TotalMinutes <= 15
                ? "Online"
                : "Offline",
            AllowedSystems = user.AllowedSystems ?? "STARS",
            DmsRole = user.DmsRole ?? ((user.AllowedSystems != null && user.AllowedSystems.Contains("DMS")) ? "Encoder" : null),
            DmsAreas = !string.IsNullOrWhiteSpace(user.DmsAreas)
                ? user.DmsAreas.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList()
                : ((user.AllowedSystems != null && user.AllowedSystems.Contains("DMS")) ? new List<string> { "Manila" } : null),
            FomsRole = user.FomsRole ?? ((user.AllowedSystems != null && user.AllowedSystems.Contains("FOMS")) ? "Accountant" : null)
        };
    }


    public async System.Threading.Tasks.Task SeedDefaultManagerAsync()
    {
        var managerEmail = "manager@stars.com";
        var managerExists = await _db.Users.AnyAsync(u => u.Email.ToLower() == managerEmail.ToLower());

        if (managerExists)
        {
            _logger.LogInformation("Default manager already exists");
            return;
        }

        var passwordHasher = new PasswordHasher<User>();
        var tempPassword = "Manager@2024!Temp";

        var manager = new User
        {
            EmployeeNumber = "MGR001",
            Email = managerEmail,
            FirstName = "System",
            LastName = "Manager",
            Role = UserRole.Manager,
            IsActive = true,
            IsDeactivated = false,
            IsEmailVerified = true,
            IsPasswordChanged = false,
            CreatedAt = DateTime.UtcNow
        };

        manager.PasswordHash = passwordHasher.HashPassword(manager, tempPassword);

        _db.Users.Add(manager);
        await _db.SaveChangesAsync();

        _logger.LogInformation("Default manager created: {Email} with temporary password: [REDACTED_TEMP_PASSWORD]", managerEmail);
    }

    public async System.Threading.Tasks.Task SeedTestAccountsAsync()
    {
        // ============================================================================
        // FOR TESTING ONLY - REMOVE FOR PRODUCTION
        // These accounts are for development and testing purposes only.
        // They should be removed or disabled before deploying to production.
        // ============================================================================

        var departments = await _db.Departments.ToListAsync();
        var coordinatorDept = departments.FirstOrDefault(d => d.Name == "Coordinator and Customer Service Team");
        var dispatchDept = departments.FirstOrDefault(d => d.Name == "Dispatch Team");
        var forwardingDept = departments.FirstOrDefault(d => d.Name == "Forwarding and Delivery Team");

        var testAccounts = new[]
        {
            new { EmployeeNumber = "CRD001", Email = "coordinator1@stars.com", FirstName = "Test", LastName = "Coordinator1", Role = UserRole.Coordinator, DepartmentId = coordinatorDept?.Id },
            new { EmployeeNumber = "CRD002", Email = "coordinator2@stars.com", FirstName = "Test", LastName = "Coordinator2", Role = UserRole.Coordinator, DepartmentId = dispatchDept?.Id },
            new { EmployeeNumber = "DSP001", Email = "dispatcher1@stars.com", FirstName = "Test", LastName = "Dispatcher1", Role = UserRole.Dispatcher, DepartmentId = dispatchDept?.Id },
            new { EmployeeNumber = "DSP002", Email = "dispatcher2@stars.com", FirstName = "Test", LastName = "Dispatcher2", Role = UserRole.Dispatcher, DepartmentId = dispatchDept?.Id },
            new { EmployeeNumber = "ENC001", Email = "encoder1@stars.com", FirstName = "Test", LastName = "Encoder1", Role = UserRole.Encoder, DepartmentId = forwardingDept?.Id },
            new { EmployeeNumber = "ENC002", Email = "encoder2@stars.com", FirstName = "Test", LastName = "Encoder2", Role = UserRole.Encoder, DepartmentId = forwardingDept?.Id },
            new { EmployeeNumber = "CRS001", Email = "courier1@stars.com", FirstName = "Test", LastName = "Courier1", Role = UserRole.Courier, DepartmentId = dispatchDept?.Id },
            new { EmployeeNumber = "CRS002", Email = "courier2@stars.com", FirstName = "Test", LastName = "Courier2", Role = UserRole.Courier, DepartmentId = forwardingDept?.Id }
        };

        var passwordHasher = new PasswordHasher<User>();
        var tempPassword = "Test@2024!Pass";

        foreach (var account in testAccounts)
        {
            var exists = await _db.Users.AnyAsync(u => u.Email.ToLower() == account.Email.ToLower());
            if (exists)
            {
                _logger.LogInformation("Test account already exists: {Email}", account.Email);
                continue;
            }

            var user = new User
            {
                EmployeeNumber = account.EmployeeNumber,
                Email = account.Email,
                FirstName = account.FirstName,
                LastName = account.LastName,
                Role = account.Role,
                DepartmentId = account.DepartmentId,
                IsActive = true,
                IsDeactivated = false,
                IsEmailVerified = true,
                IsPasswordChanged = false,
                CreatedAt = DateTime.UtcNow
            };

            user.PasswordHash = passwordHasher.HashPassword(user, tempPassword);
            var verificationToken = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32))
            .Replace("+", "-")
            .Replace("/", "_")
            .TrimEnd('=');
        user.EmailVerificationToken = TokenHasher.HashToken(verificationToken);
        user.EmailVerificationTokenExpiry = DateTime.UtcNow.AddHours(24);

        _db.Users.Add(user);

            _logger.LogInformation("Test account created: {Email} ({Role}) with password: [REDACTED_TEMP_PASSWORD]", account.Email, account.Role);
        }

        await _db.SaveChangesAsync();
        _logger.LogInformation("Test accounts seeding completed");
    }

    private async System.Threading.Tasks.Task RevokeUserSessionsAndPendingChallengesAsync(Guid userId, string reason, DateTime now)
    {
        // SEC-20: an unconfirmed authenticator enrollment never survives deactivation or archiving
        var user = await _db.Users.FindAsync(userId);
        if (user is not null)
            user.TotpPendingSecretEncrypted = null;

        var activeSessions = await _db.UserSessions
            .Where(s => s.UserId == userId && s.RevokedAt == null)
            .ToListAsync();

        foreach (var session in activeSessions)
        {
            session.RevokedAt = now;
            session.RevokedReason = reason;
        }

        var pendingChallenges = await _db.MfaChallenges
            .Where(c => c.UserId == userId && c.Status == MfaChallengeStatus.Pending)
            .ToListAsync();

        foreach (var challenge in pendingChallenges)
        {
            challenge.Status = MfaChallengeStatus.Cancelled;
            _mfaChallengeCache?.Invalidate(challenge.Id);
        }

        // EC-12: a deactivated or archived account keeps no trusted browser
        await Backend.Modules.AuthenticationAndCredentials.TrustedDeviceRevocation.RevokeAllActiveAsync(
            _db, _trustedDeviceCache, userId, TrustedDeviceRevokedReasons.AccountDeactivated, now);
    }
}
