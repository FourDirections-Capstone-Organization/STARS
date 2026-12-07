using System.Net;
using System.Text.Json;
using Backend.Modules.TaskManagement.Groq;
using FluentAssertions;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Moq;
using Xunit;

namespace Backend.Tests.AI_Expert_System_Tests;

public class GroqTaskSuggestionServiceTests
{
    private class MockHttpMessageHandler : HttpMessageHandler
    {
        public int CallCount { get; private set; }
        public HttpRequestMessage? LastRequest { get; private set; }
        public string ResponseContent { get; set; } = string.Empty;
        public HttpStatusCode StatusCode { get; set; } = HttpStatusCode.OK;

        public MockHttpMessageHandler(string responseContent = "")
        {
            ResponseContent = responseContent;
        }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            CallCount++;
            LastRequest = request;
            return Task.FromResult(new HttpResponseMessage(StatusCode)
            {
                Content = new StringContent(ResponseContent, System.Text.Encoding.UTF8, "application/json")
            });
        }
    }

    private static string WrapGroqResponse(string suggestionText)
    {
        var innerJson = JsonSerializer.Serialize(new { suggestion = suggestionText });
        var groqEnvelope = new
        {
            id = "chatcmpl-test-123",
            choices = new[]
            {
                new
                {
                    message = new { role = "assistant", content = innerJson },
                    finish_reason = "stop"
                }
            }
        };
        return JsonSerializer.Serialize(groqEnvelope);
    }

    private static (GroqTaskSuggestionService Service, MockHttpMessageHandler Handler, IMemoryCache Cache) CreateService(
        GroqSettings? settings = null,
        string responseContent = "")
    {
        settings ??= new GroqSettings
        {
            ApiKey = "gsk_mock_api_key_test_12345",
            Model = "openai/gpt-oss-120b",
            Endpoint = "https://api.groq.com/openai/v1/chat/completions",
            CacheDurationMinutes = 60,
            Temperature = 0.2,
            MaxTokens = 1024,
            DisableDotEnvResolution = true
        };

        var handler = new MockHttpMessageHandler(responseContent);
        var httpClient = new HttpClient(handler);
        var factoryMock = new Mock<IHttpClientFactory>();
        factoryMock.Setup(f => f.CreateClient(GroqSuitabilityService.HttpClientName)).Returns(httpClient);

        var cache = new MemoryCache(new MemoryCacheOptions());
        var logger = new Mock<ILogger<GroqTaskSuggestionService>>();

        var service = new GroqTaskSuggestionService(
            factoryMock.Object,
            Options.Create(settings),
            cache,
            logger.Object);

        return (service, handler, cache);
    }

    [Fact]
    public async Task SuggestTaskTextAsync_DescriptionFromTitle_ReturnsSuggestionAndCaches()
    {
        var expected = "Audit all Q3 warehouse inventory logs, reconcile discrepancies with dispatch records, and submit the signed verification report.";
        var (service, handler, _) = CreateService(responseContent: WrapGroqResponse(expected));

        var request = new TaskTextSuggestionRequestDTO
        {
            Mode = "description",
            Title = "Audit Q3 Warehouse Inventory",
            Classification = 1,
            Priority = 2
        };

        var first = await service.SuggestTaskTextAsync(request);
        first.IsSuccess.Should().BeTrue();
        first.Data.Should().NotBeNull();
        first.Data!.Mode.Should().Be("description");
        first.Data.Suggestion.Should().Be(expected);
        first.Data.FromCache.Should().BeFalse();
        handler.CallCount.Should().Be(1);

        // Second identical request should hit cache
        var second = await service.SuggestTaskTextAsync(request);
        second.IsSuccess.Should().BeTrue();
        second.Data!.FromCache.Should().BeTrue();
        second.Data.Suggestion.Should().Be(expected);
        handler.CallCount.Should().Be(1);
    }

    [Fact]
    public async Task SuggestTaskTextAsync_TitleFromDescription_SanitizesQuotesAndTrailingPeriod()
    {
        var (service, handler, _) = CreateService(responseContent: WrapGroqResponse("\"Reconcile Q3 Inventory Logs.\""));

        var request = new TaskTextSuggestionRequestDTO
        {
            Mode = "title",
            Description = "Review all Q3 inventory logs against warehouse dispatch sheets and flag any missing items for supervisor sign-off."
        };

        var result = await service.SuggestTaskTextAsync(request);
        result.IsSuccess.Should().BeTrue();
        result.Data!.Mode.Should().Be("title");
        result.Data.Suggestion.Should().Be("Reconcile Q3 Inventory Logs");
        handler.CallCount.Should().Be(1);
    }

    [Fact]
    public async Task SuggestTaskTextAsync_RegenerateTrue_BypassesCache()
    {
        var (service, handler, _) = CreateService(responseContent: WrapGroqResponse("First generated description."));

        var request = new TaskTextSuggestionRequestDTO
        {
            Mode = "description",
            Title = "Verify Daily Dispatch Waybills"
        };

        var first = await service.SuggestTaskTextAsync(request);
        first.IsSuccess.Should().BeTrue();
        handler.CallCount.Should().Be(1);

        handler.ResponseContent = WrapGroqResponse("Second regenerated description.");
        request.Regenerate = true;

        var second = await service.SuggestTaskTextAsync(request);
        second.IsSuccess.Should().BeTrue();
        second.Data!.FromCache.Should().BeFalse();
        second.Data.Suggestion.Should().Be("Second regenerated description.");
        handler.CallCount.Should().Be(2);
    }

    [Fact]
    public async Task SuggestTaskTextAsync_InvalidModeOrShortInput_ReturnsValidationFailure()
    {
        var (service, handler, _) = CreateService();

        var badMode = await service.SuggestTaskTextAsync(new TaskTextSuggestionRequestDTO { Mode = "invalid", Title = "Valid Title" });
        badMode.IsSuccess.Should().BeFalse();

        var shortTitle = await service.SuggestTaskTextAsync(new TaskTextSuggestionRequestDTO { Mode = "description", Title = "Hi" });
        shortTitle.IsSuccess.Should().BeFalse();

        var shortDesc = await service.SuggestTaskTextAsync(new TaskTextSuggestionRequestDTO { Mode = "title", Description = "Too short" });
        shortDesc.IsSuccess.Should().BeFalse();

        handler.CallCount.Should().Be(0);
    }

    [Fact]
    public async Task SuggestTaskTextAsync_MissingApiKey_ReturnsGracefulFailure()
    {
        var settings = new GroqSettings
        {
            ApiKey = string.Empty,
            DisableDotEnvResolution = true
        };
        var (service, handler, _) = CreateService(settings: settings);

        var result = await service.SuggestTaskTextAsync(new TaskTextSuggestionRequestDTO
        {
            Mode = "description",
            Title = "Endorse Client Invoice"
        });

        result.IsSuccess.Should().BeFalse();
        result.Message.Should().Contain("API key");
        handler.CallCount.Should().Be(0);
    }

    [Fact]
    public async Task SuggestTaskTextAsync_UpstreamHttpError_ReturnsGracefulFailure()
    {
        var (service, handler, _) = CreateService(responseContent: "{\"error\":\"rate_limit\"}");
        handler.StatusCode = HttpStatusCode.TooManyRequests;

        var result = await service.SuggestTaskTextAsync(new TaskTextSuggestionRequestDTO
        {
            Mode = "description",
            Title = "Endorse Client Invoice"
        });

        result.IsSuccess.Should().BeFalse();
        result.Message.Should().Contain("429");
    }
}
