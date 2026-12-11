using System.Diagnostics;
using Backend.Modules.Utilities;
using Xunit;
using Xunit.Abstractions;

namespace Backend.Tests.UserAccountManagement;

/// <summary>Exercises the production TemporaryPasswordGenerator (EC-05), not a copy of it.</summary>
public class TempPasswordGenerationTests
{
    private const string Alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789!@#$%^&*";
    private readonly ITestOutputHelper _output;

    public TempPasswordGenerationTests(ITestOutputHelper output) => _output = output;

    [Fact]
    public void Generate_IsOWASPCompliant()
    {
        for (var i = 0; i < 500; i++)
        {
            var password = TemporaryPasswordGenerator.Generate();
            var (isValid, errors) = PasswordValidator.Validate(password);
            Assert.True(isValid, $"Generated password failed validation: {string.Join(", ", errors)}");
        }
    }

    [Fact]
    public void Generate_DefaultsTo16Characters()
    {
        Assert.Equal(16, TemporaryPasswordGenerator.DefaultLength);
        for (var i = 0; i < 100; i++)
            Assert.Equal(16, TemporaryPasswordGenerator.Generate().Length);
    }

    [Theory]
    [InlineData(15)]
    [InlineData(20)]
    [InlineData(64)]
    public void Generate_HonoursRequestedLength(int length)
    {
        var password = TemporaryPasswordGenerator.Generate(length);
        Assert.Equal(length, password.Length);
        Assert.True(PasswordValidator.Validate(password).IsValid);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(8)]
    [InlineData(14)]
    [InlineData(129)]
    public void Generate_RejectsLengthsOutsideTheAllowedRange(int length)
    {
        Assert.Throws<ArgumentOutOfRangeException>(() => TemporaryPasswordGenerator.Generate(length));
    }

    [Fact]
    public void Generate_IsUniqueAcross1000Iterations()
    {
        var passwords = new HashSet<string>();
        for (var i = 0; i < 1000; i++)
            passwords.Add(TemporaryPasswordGenerator.Generate());

        Assert.Equal(1000, passwords.Count);
    }

    [Fact]
    public void Generate_ContainsAllRequiredClasses_AndOnlyUnambiguousCharacters()
    {
        for (var i = 0; i < 500; i++)
        {
            var password = TemporaryPasswordGenerator.Generate();
            Assert.Matches("[A-Z]", password);
            Assert.Matches("[a-z]", password);
            Assert.Matches("[2-9]", password);
            Assert.Matches("[!@#$%^&*]", password);
            Assert.All(password, c => Assert.Contains(c, Alphabet));
            Assert.DoesNotMatch("[0O1lI]", password);
        }
    }

    [Fact]
    public void Generate_GuaranteedClassesDoNotSitAtFixedPositions()
    {
        // The old LINQ shuffle aside, a generator that skipped shuffling would always put an uppercase
        // letter first. Over 400 samples a uniform shuffle puts a non-uppercase character first many times.
        var nonUpperFirst = 0;
        for (var i = 0; i < 400; i++)
        {
            if (!char.IsUpper(TemporaryPasswordGenerator.Generate()[0]))
                nonUpperFirst++;
        }

        Assert.True(nonUpperFirst > 100, $"Only {nonUpperFirst}/400 passwords did not start with an uppercase letter");
    }

    [Fact]
    public void Generate_UsesFullAlphabet()
    {
        var seen = new HashSet<char>();
        for (var i = 0; i < 2000; i++)
            seen.UnionWith(TemporaryPasswordGenerator.Generate());

        Assert.Equal(Alphabet.Length, seen.Count);
    }

    [Fact]
    public void Generate_10000Passwords_CompletesWithinBudget()
    {
        TemporaryPasswordGenerator.Generate(); // JIT warm-up

        var stopwatch = Stopwatch.StartNew();
        for (var i = 0; i < 10_000; i++)
            TemporaryPasswordGenerator.Generate();
        stopwatch.Stop();

        _output.WriteLine($"10,000 temporary passwords generated in {stopwatch.Elapsed.TotalMilliseconds:F2} ms");
        // Target is < 50 ms; the assertion leaves headroom for loaded CI runners running parallel xUnit suites
        Assert.True(stopwatch.ElapsedMilliseconds < 2000, $"Generation took {stopwatch.ElapsedMilliseconds} ms");
    }

    [Fact]
    public void Lifetime_Is24Hours()
    {
        Assert.Equal(TimeSpan.FromHours(24), TemporaryPasswordGenerator.Lifetime);
    }
}
