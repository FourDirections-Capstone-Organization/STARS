using System.Security.Cryptography;
using System.Text;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Modules.AuthenticationAndCredentials;
using Backend.Modules.AuthenticationAndCredentials.Jwt;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;
using Xunit;

namespace Backend.Tests.AuthenticationAndCredentials;

/// <summary>
/// Step 2 of the authenticator app MFA plan: RFC 6238 TOTP, RFC 4648 Base32, AES-256-GCM secret
/// protection, TOTP settings clamps and the extended challenge cache snapshot.
/// </summary>
public class TotpCryptoAndProtectorTests
{
    // RFC 6238 Appendix B / RFC 4226 Appendix D shared secret (ASCII "12345678901234567890")
    private static readonly byte[] RfcSecret = Encoding.ASCII.GetBytes("12345678901234567890");

    private const string MasterKeyA = "unit-test-master-key-A-0123456789abcdef";
    private const string MasterKeyB = "unit-test-master-key-B-0123456789abcdef";

    // ---------------- RFC 6238 / RFC 4226 ----------------

    [Theory]
    [InlineData(59L, "94287082")]
    [InlineData(1111111109L, "07081804")]
    [InlineData(1111111111L, "14050471")]
    [InlineData(1234567890L, "89005924")]
    [InlineData(2000000000L, "69279037")]
    [InlineData(20000000000L, "65353130")]
    public void ComputeTotpCode_MatchesRfc6238Sha1TestVectors(long unixSeconds, string expected)
    {
        var utc = DateTimeOffset.FromUnixTimeSeconds(unixSeconds).UtcDateTime;
        var step = TotpHelper.GetTimeStep(utc, 30);

        Assert.Equal(expected, TotpHelper.ComputeTotpCode(RfcSecret, step, digits: 8));
    }

    [Theory]
    [InlineData(0, "755224")]
    [InlineData(1, "287082")]
    [InlineData(2, "359152")]
    [InlineData(3, "969429")]
    [InlineData(4, "338314")]
    [InlineData(5, "254676")]
    [InlineData(6, "287922")]
    [InlineData(7, "162583")]
    [InlineData(8, "399871")]
    [InlineData(9, "520489")]
    public void ComputeTotpCode_SixDigits_MatchesRfc4226HotpTestVectors(long counter, string expected)
    {
        Assert.Equal(expected, TotpHelper.ComputeTotpCode(RfcSecret, counter));
    }

    [Fact]
    public void GetTimeStep_Uses30SecondStepsFromUnixEpoch()
    {
        Assert.Equal(0, TotpHelper.GetTimeStep(DateTime.UnixEpoch));
        Assert.Equal(0, TotpHelper.GetTimeStep(DateTime.UnixEpoch.AddSeconds(29)));
        Assert.Equal(1, TotpHelper.GetTimeStep(DateTime.UnixEpoch.AddSeconds(30)));
        Assert.Equal(37037037, TotpHelper.GetTimeStep(DateTimeOffset.FromUnixTimeSeconds(1111111111).UtcDateTime));
    }

    [Fact]
    public void TryVerifyTotp_AcceptsCurrentStepAndOneStepSkewInEitherDirection()
    {
        var now = DateTimeOffset.FromUnixTimeSeconds(1_700_000_015).UtcDateTime;
        var current = TotpHelper.GetTimeStep(now);

        foreach (var step in new[] { current - 1, current, current + 1 })
        {
            var code = TotpHelper.ComputeTotpCode(RfcSecret, step);
            Assert.True(TotpHelper.TryVerifyTotp(RfcSecret, code, now, 30, 1, null, out var matched));
            Assert.Equal(step, matched);
        }
    }

    [Fact]
    public void TryVerifyTotp_RejectsCodesOutsideTheSkewWindow()
    {
        var now = DateTimeOffset.FromUnixTimeSeconds(1_700_000_015).UtcDateTime;
        var current = TotpHelper.GetTimeStep(now);

        foreach (var step in new[] { current - 2, current + 2 })
        {
            var code = TotpHelper.ComputeTotpCode(RfcSecret, step);
            Assert.False(TotpHelper.TryVerifyTotp(RfcSecret, code, now, 30, 1, null, out var matched));
            Assert.Equal(-1, matched);
        }

        // With zero skew even the adjacent step is rejected
        var previous = TotpHelper.ComputeTotpCode(RfcSecret, current - 1);
        Assert.False(TotpHelper.TryVerifyTotp(RfcSecret, previous, now, 30, 0, null, out _));
    }

    [Fact]
    public void VerifyTotp_RejectsReplayOfAlreadyUsedStep_Rfc6238Section5_2()
    {
        var now = DateTimeOffset.FromUnixTimeSeconds(1_700_000_015).UtcDateTime;
        var current = TotpHelper.GetTimeStep(now);
        var code = TotpHelper.ComputeTotpCode(RfcSecret, current);

        // First use succeeds
        Assert.Equal(TotpVerificationResult.Valid,
            TotpHelper.VerifyTotp(RfcSecret, code, now, 30, 1, current - 1, out var matched));
        Assert.Equal(current, matched);

        // Same code again (lastUsed = current) is a replay, not merely "wrong"
        Assert.Equal(TotpVerificationResult.Replayed,
            TotpHelper.VerifyTotp(RfcSecret, code, now, 30, 1, current, out matched));
        Assert.Equal(-1, matched);
        Assert.False(TotpHelper.TryVerifyTotp(RfcSecret, code, now, 30, 1, current, out _));

        // An earlier step inside the window is also a replay once a later step was used
        var older = TotpHelper.ComputeTotpCode(RfcSecret, current - 1);
        Assert.Equal(TotpVerificationResult.Replayed,
            TotpHelper.VerifyTotp(RfcSecret, older, now, 30, 1, current, out _));

        // A wrong code stays Invalid
        Assert.Equal(TotpVerificationResult.Invalid,
            TotpHelper.VerifyTotp(RfcSecret, WrongCode(code), now, 30, 1, current, out _));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("12345")]
    [InlineData("1234567")]
    [InlineData("12a456")]
    [InlineData("１２３４５６")] // full-width digits are not ASCII digits
    public void TryVerifyTotp_RejectsMalformedCodes(string? code)
    {
        Assert.False(TotpHelper.TryVerifyTotp(RfcSecret, code, DateTime.UtcNow, 30, 1, null, out _));
    }

    [Fact]
    public void TryVerifyTotp_IgnoresSpacesInsideTheCode()
    {
        var now = DateTime.UtcNow;
        var code = TotpHelper.ComputeTotpCode(RfcSecret, TotpHelper.GetTimeStep(now));

        Assert.True(TotpHelper.TryVerifyTotp(RfcSecret, $"{code[..3]} {code[3..]}", now, 30, 1, null, out _));
    }

    [Fact]
    public void TryVerifyTotp_RejectsCodeFromAnotherSecret()
    {
        var now = DateTime.UtcNow;
        var other = TotpHelper.GenerateSecret();
        var code = TotpHelper.ComputeTotpCode(other, TotpHelper.GetTimeStep(now));

        // Can collide with probability ~3e-6; regenerate once to keep the test deterministic in practice
        if (TotpHelper.TryVerifyTotp(RfcSecret, code, now, 30, 1, null, out _))
        {
            other = TotpHelper.GenerateSecret();
            code = TotpHelper.ComputeTotpCode(other, TotpHelper.GetTimeStep(now));
        }

        Assert.False(TotpHelper.TryVerifyTotp(RfcSecret, code, now, 30, 1, null, out _));
    }

    // ---------------- Secrets & Base32 ----------------

    [Fact]
    public void GenerateSecret_Returns160BitCsprngSecretsByDefault()
    {
        var a = TotpHelper.GenerateSecret();
        var b = TotpHelper.GenerateSecret();

        Assert.Equal(20, a.Length);
        Assert.NotEqual(a, b);
        Assert.Equal(32, TotpHelper.GenerateSecret(32).Length);
        Assert.Throws<ArgumentOutOfRangeException>(() => TotpHelper.GenerateSecret(8));
        Assert.Throws<ArgumentOutOfRangeException>(() => TotpHelper.GenerateSecret(65));
    }

    [Theory]
    [InlineData("", "")]
    [InlineData("f", "MY")]
    [InlineData("fo", "MZXQ")]
    [InlineData("foo", "MZXW6")]
    [InlineData("foob", "MZXW6YQ")]
    [InlineData("fooba", "MZXW6YTB")]
    [InlineData("foobar", "MZXW6YTBOI")]
    public void Base32_MatchesRfc4648TestVectorsUnpadded(string plain, string expected)
    {
        var bytes = Encoding.ASCII.GetBytes(plain);

        Assert.Equal(expected, TotpHelper.ToBase32(bytes));
        Assert.Equal(bytes, TotpHelper.FromBase32(expected));
    }

    [Fact]
    public void Base32_TwentyByteSecret_Encodes32CharsWithoutPaddingAndRoundTrips()
    {
        for (int i = 0; i < 50; i++)
        {
            var secret = TotpHelper.GenerateSecret();
            var encoded = TotpHelper.ToBase32(secret);

            Assert.Equal(32, encoded.Length);
            Assert.DoesNotContain('=', encoded);
            Assert.Matches("^[A-Z2-7]{32}$", encoded);
            Assert.Equal(secret, TotpHelper.FromBase32(encoded));
        }
    }

    [Fact]
    public void FromBase32_AcceptsLowercaseGroupedAndPaddedInput()
    {
        var expected = Encoding.ASCII.GetBytes("foobar");

        Assert.Equal(expected, TotpHelper.FromBase32("mzxw 6ytb oi"));
        Assert.Equal(expected, TotpHelper.FromBase32("MZXW-6YTB-OI"));
        Assert.Equal(expected, TotpHelper.FromBase32("MZXW6YTBOI======"));
    }

    [Theory]
    [InlineData("MZXW1")] // '1' is not in the RFC 4648 alphabet
    [InlineData("MZ0W6")]
    [InlineData("MZXW=6")]
    public void FromBase32_RejectsInvalidInput(string input)
    {
        Assert.Throws<FormatException>(() => TotpHelper.FromBase32(input));
    }

    // ---------------- otpauth:// Key URI ----------------

    [Fact]
    public void BuildOtpAuthUri_FollowsGoogleAuthenticatorKeyUriFormat()
    {
        var uri = TotpHelper.BuildOtpAuthUri("Speedex STARS", "jane.doe@speedex.com", "JBSWY3DPEHPK3PXP");

        Assert.Equal(
            "otpauth://totp/Speedex%20STARS:jane.doe%40speedex.com" +
            "?secret=JBSWY3DPEHPK3PXP&issuer=Speedex%20STARS&algorithm=SHA1&digits=6&period=30",
            uri);
    }

    [Fact]
    public void BuildOtpAuthUri_NormalizesGroupedSecretAndRejectsReservedColons()
    {
        var uri = TotpHelper.BuildOtpAuthUri("Speedex STARS", "a@b.com", "jbsw y3dp ehpk 3pxp");
        Assert.Contains("secret=JBSWY3DPEHPK3PXP&", uri);

        Assert.Throws<ArgumentException>(() => TotpHelper.BuildOtpAuthUri("Bad:Issuer", "a@b.com", "JBSWY3DP"));
        Assert.Throws<ArgumentException>(() => TotpHelper.BuildOtpAuthUri("Speedex STARS", "a:b", "JBSWY3DP"));
        Assert.Throws<ArgumentException>(() => TotpHelper.BuildOtpAuthUri("Speedex STARS", "a@b.com", " "));
    }

    // ---------------- AES-256-GCM protector ----------------

    [Fact]
    public void Protector_RoundTripsSecretWithVersionedPayload()
    {
        var protector = new TotpSecretProtector(MasterKeyA);
        var userId = Guid.NewGuid();
        var secret = TotpHelper.GenerateSecret();

        var payload = protector.Protect(userId, secret);

        Assert.StartsWith("v1:", payload);
        // 12-byte nonce + 16-byte tag + 20-byte ciphertext = 48 bytes
        Assert.Equal(48, Convert.FromBase64String(payload[3..]).Length);
        Assert.Equal(secret, protector.Unprotect(userId, payload));
    }

    [Fact]
    public void Protector_PayloadNeverContainsPlaintextAndFitsColumn()
    {
        var protector = new TotpSecretProtector(MasterKeyA);
        var userId = Guid.NewGuid();
        var secret = TotpHelper.GenerateSecret(32);

        var payload = protector.Protect(userId, secret);

        Assert.True(payload.Length <= 256, "Payload must fit the 256-char TotpSecretEncrypted column.");
        Assert.DoesNotContain(TotpHelper.ToBase32(secret), payload);
        Assert.DoesNotContain(Convert.ToBase64String(secret), payload);
    }

    [Fact]
    public void Protector_UsesFreshNonceForEveryEncryption()
    {
        var protector = new TotpSecretProtector(MasterKeyA);
        var userId = Guid.NewGuid();
        var secret = TotpHelper.GenerateSecret();

        var first = protector.Protect(userId, secret);
        var second = protector.Protect(userId, secret);

        Assert.NotEqual(first, second);
        Assert.NotEqual(Convert.FromBase64String(first[3..])[..12], Convert.FromBase64String(second[3..])[..12]);
    }

    [Theory]
    [InlineData(0)]   // nonce
    [InlineData(12)]  // tag
    [InlineData(28)]  // ciphertext
    [InlineData(47)]  // last ciphertext byte
    public void Protector_FailsClosedOnAnyTamperedByte(int byteIndex)
    {
        var protector = new TotpSecretProtector(MasterKeyA);
        var userId = Guid.NewGuid();
        var raw = Convert.FromBase64String(protector.Protect(userId, TotpHelper.GenerateSecret())[3..]);

        raw[byteIndex] ^= 0x01;
        var tampered = "v1:" + Convert.ToBase64String(raw);

        Assert.Throws<CryptographicException>(() => protector.Unprotect(userId, tampered));
        Assert.False(protector.TryUnprotect(userId, tampered, out var secret));
        Assert.Empty(secret);
    }

    [Fact]
    public void Protector_RejectsCiphertextCopiedToAnotherUser_AadBinding()
    {
        var protector = new TotpSecretProtector(MasterKeyA);
        var payload = protector.Protect(Guid.NewGuid(), TotpHelper.GenerateSecret());

        Assert.Throws<CryptographicException>(() => protector.Unprotect(Guid.NewGuid(), payload));
    }

    [Fact]
    public void Protector_RejectsPayloadFromDifferentMasterKey()
    {
        var userId = Guid.NewGuid();
        var payload = new TotpSecretProtector(MasterKeyA).Protect(userId, TotpHelper.GenerateSecret());

        Assert.Throws<CryptographicException>(() => new TotpSecretProtector(MasterKeyB).Unprotect(userId, payload));
    }

    [Theory]
    [InlineData("")]
    [InlineData("v2:AAAA")]
    [InlineData("v1:not-base64!!")]
    [InlineData("v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==")] // 28 bytes: no ciphertext
    public void Protector_RejectsMalformedPayloads(string payload)
    {
        var protector = new TotpSecretProtector(MasterKeyA);

        Assert.Throws<CryptographicException>(() => protector.Unprotect(Guid.NewGuid(), payload));
        Assert.False(protector.TryUnprotect(Guid.NewGuid(), payload, out _));
        Assert.False(protector.TryUnprotect(Guid.NewGuid(), null, out _));
    }

    [Theory]
    [InlineData("")]
    [InlineData("too-short-key")]
    public void Protector_RequiresMasterKeyOfAtLeast32Characters(string masterKey)
    {
        Assert.Throws<InvalidOperationException>(() => new TotpSecretProtector(masterKey));
    }

    [Fact]
    public void Protector_FallsBackToJwtSecretWhenTotpEncryptionKeyIsEmpty()
    {
        var userId = Guid.NewGuid();
        var fromOptions = new TotpSecretProtector(
            Options.Create(new MfaSettings { TotpEncryptionKey = "" }),
            Options.Create(new JwtSettings { SecretKey = MasterKeyB }));

        var payload = fromOptions.Protect(userId, RfcSecret);

        Assert.Equal(RfcSecret, new TotpSecretProtector(MasterKeyB).Unprotect(userId, payload));
    }

    [Fact]
    public void Protector_PrefersDedicatedTotpEncryptionKeyOverJwtSecret()
    {
        var userId = Guid.NewGuid();
        var fromOptions = new TotpSecretProtector(
            Options.Create(new MfaSettings { TotpEncryptionKey = MasterKeyA }),
            Options.Create(new JwtSettings { SecretKey = MasterKeyB }));

        var payload = fromOptions.Protect(userId, RfcSecret);

        Assert.Equal(RfcSecret, new TotpSecretProtector(MasterKeyA).Unprotect(userId, payload));
        Assert.False(new TotpSecretProtector(MasterKeyB).TryUnprotect(userId, payload, out _));
    }

    [Fact]
    public void DeriveKey_IsHkdfSha256WithDedicatedDomainLabel()
    {
        var master = Encoding.UTF8.GetBytes(MasterKeyA);

        var derived = TotpSecretProtector.DeriveKey(master);
        var otherLabel = HKDF.DeriveKey(HashAlgorithmName.SHA256, master, 32,
            Encoding.UTF8.GetBytes("STARS-MFA-TOTP-HKDF-SALT-V1"), Encoding.UTF8.GetBytes("STARS-JWT-SIGNING"));

        Assert.Equal(32, derived.Length);
        Assert.NotEqual(master[..32], derived);                 // never the raw master key
        Assert.NotEqual(SHA256.HashData(master), derived);       // not a bare hash either
        Assert.NotEqual(otherLabel, derived);                    // info label separates domains
        Assert.Equal(derived, TotpSecretProtector.DeriveKey(master)); // deterministic
        Assert.Equal("STARS-MFA-TOTP-AES256GCM-V1", TotpSecretProtector.KeyDerivationInfo);
    }

    // ---------------- Settings, cache & contracts ----------------

    [Fact]
    public void MfaSettings_TotpDefaults_MatchRfc6238AndGoogleAuthenticator()
    {
        var settings = new MfaSettings();

        Assert.Equal("Speedex STARS", settings.EffectiveTotpIssuer);
        Assert.Equal(30, settings.EffectiveTotpPeriodSeconds);
        Assert.Equal(1, settings.EffectiveTotpAllowedClockSkewSteps);
        Assert.Equal(20, settings.EffectiveTotpSecretBytes);
        Assert.Equal(6, MfaSettings.TotpDigits);
        Assert.Equal(string.Empty, settings.TotpEncryptionKey);
    }

    [Theory]
    [InlineData(60, 1, 10, 30, 1, 20)]
    [InlineData(15, -3, 64, 30, 0, 32)]
    [InlineData(30, 5, 20, 30, 2, 20)]
    public void MfaSettings_TotpValues_AreClamped(
        int period, int skew, int secretBytes, int expectedPeriod, int expectedSkew, int expectedBytes)
    {
        var settings = new MfaSettings
        {
            TotpPeriodSeconds = period,
            TotpAllowedClockSkewSteps = skew,
            TotpSecretBytes = secretBytes
        };

        Assert.Equal(expectedPeriod, settings.EffectiveTotpPeriodSeconds);
        Assert.Equal(expectedSkew, settings.EffectiveTotpAllowedClockSkewSteps);
        Assert.Equal(expectedBytes, settings.EffectiveTotpSecretBytes);
    }

    [Theory]
    [InlineData("", "Speedex STARS")]
    [InlineData("   ", "Speedex STARS")]
    [InlineData("Bad:Issuer", "Speedex STARS")]
    [InlineData("  Speedex QA  ", "Speedex QA")]
    public void MfaSettings_TotpIssuer_FallsBackWhenEmptyOrReserved(string configured, string expected)
    {
        Assert.Equal(expected, new MfaSettings { TotpIssuer = configured }.EffectiveTotpIssuer);
    }

    [Fact]
    public void MfaChallengeCache_SnapshotCarriesEmailSentAndTotpEnabledFlags()
    {
        using var memCache = new MemoryCache(new MemoryCacheOptions());
        var cache = new MemoryMfaChallengeCache(memCache);
        var id = Guid.NewGuid();

        cache.Set(new MfaChallengeCacheSnapshot(
            id, Guid.NewGuid(), "hash", MfaChallengeStatus.Pending,
            DateTime.UtcNow.AddMinutes(5), DateTime.UtcNow, 0,
            EmailCodeSent: false, TotpEnabled: true));

        var snapshot = cache.Get(id);
        Assert.NotNull(snapshot);
        Assert.False(snapshot!.EmailCodeSent);
        Assert.True(snapshot.TotpEnabled);

        cache.Set(snapshot with { EmailCodeSent = true });
        Assert.True(cache.Get(id)!.EmailCodeSent);
    }

    [Fact]
    public void MfaChallengeCacheSnapshot_DefaultsPreserveExistingEmailOtpBehaviour()
    {
        var snapshot = new MfaChallengeCacheSnapshot(
            Guid.NewGuid(), Guid.NewGuid(), "hash", MfaChallengeStatus.Pending,
            DateTime.UtcNow.AddMinutes(5), DateTime.UtcNow, 0);

        Assert.True(snapshot.EmailCodeSent);
        Assert.False(snapshot.TotpEnabled);
    }

    [Fact]
    public void Contracts_DefaultToEmailMethodAndDisabledTotp()
    {
        Assert.Equal("email", new MfaVerifyRequestDTO().Method);
        Assert.Equal("totp", MfaMethods.Totp);
        Assert.Equal("email", MfaMethods.Email);

        var user = new User();
        Assert.False(user.IsTotpEnabled);
        Assert.Null(user.TotpSecretEncrypted);
        Assert.Null(user.TotpPendingSecretEncrypted);
        Assert.Null(user.TotpLastUsedTimeStep);

        var challenge = new MfaChallenge();
        Assert.Null(challenge.EmailOtpSentAt);
        Assert.Null(challenge.VerifiedMethod);
        Assert.Equal(string.Empty, challenge.OtpCodeHash);

        var setup = new TotpSetupResponseDTO();
        Assert.Equal("SHA1", setup.Algorithm);
        Assert.Equal(6, setup.Digits);
        Assert.Equal(30, setup.PeriodSeconds);
    }

    private static string WrongCode(string code) =>
        new(code.Select(c => (char)('0' + ((c - '0' + 1) % 10))).ToArray());
}
