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
        public string? LastRequestBody { get; private set; }
        public bool HangUntilCancelled { get; set; }
        public Exception? ExceptionToThrow { get; set; }

        public MockHttpMessageHandler(string responseContent = "")
        {
            ResponseContent = responseContent;
        }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            CallCount++;
            LastRequest = request;
            LastRequestBody = request.Content == null ? null : await request.Content.ReadAsStringAsync(cancellationToken);
            if (ExceptionToThrow != null) throw ExceptionToThrow;
            if (HangUntilCancelled) await Task.Delay(Timeout.Infinite, cancellationToken);
            return new HttpResponseMessage(StatusCode)
            {
                Content = new StringContent(ResponseContent, System.Text.Encoding.UTF8, "application/json")
            };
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

    // Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ Phase 3: payload, normalization, clamping, status mapping, cancellation, performance Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

    [Fact]
    public async Task SuggestTaskTextAsync_SendsFastModelLowReasoningAndStrictSchema()
    {
        var (service, handler, _) = CreateService(responseContent: WrapGroqResponse("Inspect Route 4 waybills."));
        var result = await service.SuggestTaskTextAsync(new TaskTextSuggestionRequestDTO { Mode = "description", Title = "Audit Route 4 Waybills" });
        result.IsSuccess.Should().BeTrue();

        using var doc = JsonDocument.Parse(handler.LastRequestBody!);
        var root = doc.RootElement;
        root.GetProperty("model").GetString().Should().Be("openai/gpt-oss-20b");
        root.GetProperty("reasoning_effort").GetString().Should().Be("low");
        root.GetProperty("max_completion_tokens").GetInt32().Should().Be(1024);
        root.TryGetProperty("max_tokens", out _).Should().BeFalse("max_tokens is deprecated");
        var format = root.GetProperty("response_format");
        format.GetProperty("type").GetString().Should().Be("json_schema");
        var schema = format.GetProperty("json_schema");
        schema.GetProperty("name").GetString().Should().Be("task_text_suggestion");
        schema.GetProperty("strict").GetBoolean().Should().BeTrue();
        schema.GetProperty("schema").GetProperty("required")[0].GetString().Should().Be("suggestion");
    }

    [Fact]
    public async Task SuggestTaskTextAsync_TitleMode_UsesSmallerCompletionBudget()
    {
        var (service, handler, _) = CreateService(responseContent: WrapGroqResponse("Reconcile COD Collections"));
        await service.SuggestTaskTextAsync(new TaskTextSuggestionRequestDTO
        {
            Mode = "title",
            Description = "Verify all cash-on-delivery collections against deposit slips."
        });

        using var doc = JsonDocument.Parse(handler.LastRequestBody!);
        doc.RootElement.GetProperty("max_completion_tokens").GetInt32().Should().Be(512);
    }

    [Fact]
    public async Task SuggestTaskTextAsync_CustomNonGptOssModel_FallsBackToJsonObjectWithoutReasoning()
    {
        var settings = new GroqSettings
        {
            ApiKey = "gsk_mock_api_key_test_12345",
            SuggestionModel = "llama-3.3-70b-versatile",
            Endpoint = "https://api.groq.com/openai/v1/chat/completions",
            DisableDotEnvResolution = true
        };
        var (service, handler, _) = CreateService(settings, WrapGroqResponse("Inspect Route 4 waybills."));
        var result = await service.SuggestTaskTextAsync(new TaskTextSuggestionRequestDTO { Mode = "description", Title = "Audit Route 4 Waybills" });
        result.IsSuccess.Should().BeTrue();

        using var doc = JsonDocument.Parse(handler.LastRequestBody!);
        doc.RootElement.GetProperty("model").GetString().Should().Be("llama-3.3-70b-versatile");
        doc.RootElement.TryGetProperty("reasoning_effort", out _).Should().BeFalse();
        doc.RootElement.GetProperty("response_format").GetProperty("type").GetString().Should().Be("json_object");
    }

    [Fact]
    public async Task SuggestTaskTextAsync_CaseAndWhitespaceVariants_ShareOneCacheEntry()
    {
        var (service, handler, _) = CreateService(responseContent: WrapGroqResponse("Inspect Route 4 waybills."));

        var first = await service.SuggestTaskTextAsync(new TaskTextSuggestionRequestDTO { Mode = "description", Title = "Audit  Route  4" });
        var second = await service.SuggestTaskTextAsync(new TaskTextSuggestionRequestDTO { Mode = "description", Title = "  audit route 4 " });

        first.Data!.FromCache.Should().BeFalse();
        second.Data!.FromCache.Should().BeTrue();
        handler.CallCount.Should().Be(1);
    }

    [Fact]
    public async Task SuggestTaskTextAsync_OversizedInputs_AreClampedBeforePrompting()
    {
        var (service, handler, _) = CreateService(responseContent: WrapGroqResponse("Audit pasted descriptions."));

        await service.SuggestTaskTextAsync(new TaskTextSuggestionRequestDTO { Mode = "title", Description = new string('d', 5000) });
        handler.LastRequestBody.Should().NotContain(new string('d', GroqTaskSuggestionService.MaxDescriptionLength + 1));
        handler.LastRequestBody.Should().Contain(new string('d', GroqTaskSuggestionService.MaxDescriptionLength));

        await service.SuggestTaskTextAsync(new TaskTextSuggestionRequestDTO { Mode = "description", Title = new string('t', 400) });
        handler.LastRequestBody.Should().NotContain(new string('t', GroqTaskSuggestionService.MaxTitleLength + 1));
        handler.LastRequestBody.Should().Contain(new string('t', GroqTaskSuggestionService.MaxTitleLength));
    }

    [Fact]
    public async Task SuggestTaskTextAsync_OversizedModelOutput_IsCapped()
    {
        var (service, _, _) = CreateService(responseContent: WrapGroqResponse(new string('x', 5000)));
        var result = await service.SuggestTaskTextAsync(new TaskTextSuggestionRequestDTO { Mode = "description", Title = "Audit Route 4 Waybills" });
        result.Data!.Suggestion.Length.Should().BeLessThanOrEqualTo(GroqTaskSuggestionService.MaxDescriptionLength);
    }

    [Fact]
    public async Task SuggestTaskTextAsync_FailureCodes_MapToExpectedHttpStatuses()
    {
        // 400: validation
        var (svc, _, _) = CreateService();
        var validation = await svc.SuggestTaskTextAsync(new TaskTextSuggestionRequestDTO { Mode = "title", Description = "short" });
        validation.Code.Should().Be(TaskTextSuggestionErrorCodes.Validation);
        TaskTextSuggestionErrorCodes.ToStatusCode(validation.Code).Should().Be(400);

        // 429: upstream rate limit
        var (rl, rlHandler, _) = CreateService(responseContent: "{}");
        rlHandler.StatusCode = HttpStatusCode.TooManyRequests;
        var rateLimited = await rl.SuggestTaskTextAsync(new TaskTextSuggestionRequestDTO { Mode = "description", Title = "Endorse Client Invoice" });
        TaskTextSuggestionErrorCodes.ToStatusCode(rateLimited.Code).Should().Be(429);

        // 502: upstream 5xx
        var (up, upHandler, _) = CreateService(responseContent: "{}");
        upHandler.StatusCode = HttpStatusCode.InternalServerError;
        var upstream = await up.SuggestTaskTextAsync(new TaskTextSuggestionRequestDTO { Mode = "description", Title = "Endorse Client Invoice" });
        TaskTextSuggestionErrorCodes.ToStatusCode(upstream.Code).Should().Be(502);

        // 502: empty / invalid upstream JSON
        var (empty, _, _) = CreateService(responseContent: "{\"choices\":[{\"message\":{\"content\":\"\"}}]}");
        var emptyResult = await empty.SuggestTaskTextAsync(new TaskTextSuggestionRequestDTO { Mode = "description", Title = "Endorse Client Invoice" });
        TaskTextSuggestionErrorCodes.ToStatusCode(emptyResult.Code).Should().Be(502);

        // 502: network failure
        var (net, netHandler, _) = CreateService();
        netHandler.ExceptionToThrow = new HttpRequestException("connection refused");
        var network = await net.SuggestTaskTextAsync(new TaskTextSuggestionRequestDTO { Mode = "description", Title = "Endorse Client Invoice" });
        TaskTextSuggestionErrorCodes.ToStatusCode(network.Code).Should().Be(502);

        // 503: missing API key
        var (nokey, nokeyHandler, _) = CreateService(new GroqSettings { ApiKey = string.Empty, DisableDotEnvResolution = true });
        var missing = await nokey.SuggestTaskTextAsync(new TaskTextSuggestionRequestDTO { Mode = "description", Title = "Endorse Client Invoice" });
        TaskTextSuggestionErrorCodes.ToStatusCode(missing.Code).Should().Be(503);
        nokeyHandler.CallCount.Should().Be(0);
    }

    [Fact]
    public async Task SuggestTaskTextAsync_InternalTimeout_ReturnsTimeoutFailure()
    {
        var settings = new GroqSettings
        {
            ApiKey = "gsk_mock_api_key_test_12345",
            Endpoint = "https://api.groq.com/openai/v1/chat/completions",
            SuggestionTimeoutSeconds = 1,
            DisableDotEnvResolution = true
        };
        var (service, handler, _) = CreateService(settings);
        handler.HangUntilCancelled = true;

        var result = await service.SuggestTaskTextAsync(new TaskTextSuggestionRequestDTO { Mode = "description", Title = "Endorse Client Invoice" });

        result.IsSuccess.Should().BeFalse();
        TaskTextSuggestionErrorCodes.ToStatusCode(result.Code).Should().Be(504);
    }

    [Fact]
    public async Task SuggestTaskTextAsync_CallerCancellation_PropagatesInsteadOfTimeoutFailure()
    {
        var (service, handler, _) = CreateService();
        handler.HangUntilCancelled = true;
        using var cts = new CancellationTokenSource(TimeSpan.FromMilliseconds(100));

        var act = () => service.SuggestTaskTextAsync(
            new TaskTextSuggestionRequestDTO { Mode = "description", Title = "Endorse Client Invoice" }, cts.Token);

        await act.Should().ThrowAsync<OperationCanceledException>();
    }

    [Theory]
    [InlineData(TaskTextSuggestionFailureKind.Validation, 400)]
    [InlineData(TaskTextSuggestionFailureKind.RateLimited, 429)]
    [InlineData(TaskTextSuggestionFailureKind.UpstreamError, 502)]
    [InlineData(TaskTextSuggestionFailureKind.ServiceUnavailable, 503)]
    [InlineData(TaskTextSuggestionFailureKind.Timeout, 504)]
    public async Task TaskController_SuggestTaskText_MapsFailureKindToHttpStatus(TaskTextSuggestionFailureKind kind, int expectedStatus)
    {
        var failure = Backend.Models.ApiResponseDTO<TaskTextSuggestionResponseDTO>.Failure("boom");
        failure.Code = TaskTextSuggestionErrorCodes.FromKind(kind);
        var svc = new Mock<IGroqTaskSuggestionService>();
        svc.Setup(s => s.SuggestTaskTextAsync(It.IsAny<TaskTextSuggestionRequestDTO>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(failure);
        var controller = CreateController(svc.Object);

        var result = await controller.SuggestTaskText(new TaskTextSuggestionRequestDTO(), CancellationToken.None);

        var objectResult = result.Should().BeOfType<Microsoft.AspNetCore.Mvc.ObjectResult>().Subject;
        objectResult.StatusCode.Should().Be(expectedStatus);
        objectResult.Value.Should().BeSameAs(failure);
    }

    [Fact]
    public async Task TaskController_SuggestTaskText_Success_Returns200WithOriginalBody()
    {
        var success = Backend.Models.ApiResponseDTO<TaskTextSuggestionResponseDTO>.Success(
            new TaskTextSuggestionResponseDTO { Mode = "title", Suggestion = "Reconcile COD", FromCache = false }, "ok");
        var svc = new Mock<IGroqTaskSuggestionService>();
        svc.Setup(s => s.SuggestTaskTextAsync(It.IsAny<TaskTextSuggestionRequestDTO>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(success);
        var controller = CreateController(svc.Object);

        var result = await controller.SuggestTaskText(new TaskTextSuggestionRequestDTO(), CancellationToken.None);

        result.Should().BeOfType<Microsoft.AspNetCore.Mvc.OkObjectResult>().Which.Value.Should().BeSameAs(success);
    }

    private static Backend.Controllers.TaskController CreateController(IGroqTaskSuggestionService svc) =>
        new(
            new Mock<Backend.Modules.TaskManagement.ITaskService>().Object,
            new Mock<Backend.Modules.TaskManagement.ITaskWorkflowService>().Object,
            null!,
            svc);

    [Fact]
    public async Task SuggestTaskTextAsync_CacheHitPerformance_StaysWithinBudget()
    {
        var (service, handler, _) = CreateService(responseContent: WrapGroqResponse("Inspect Route 4 waybills."));
        var warm = new TaskTextSuggestionRequestDTO { Mode = "description", Title = "Audit Route 4 Waybills" };
        await service.SuggestTaskTextAsync(warm);
        handler.CallCount.Should().Be(1);

        const int iterations = 1000;
        var sw = System.Diagnostics.Stopwatch.StartNew();
        for (var i = 0; i < iterations; i++)
        {
            var r = await service.SuggestTaskTextAsync(new TaskTextSuggestionRequestDTO
            {
                Mode = "description",
                Title = i % 2 == 0 ? "AUDIT   route 4 waybills" : "audit route 4 waybills"
            });
            r.Data!.FromCache.Should().BeTrue();
        }
        sw.Stop();

        handler.CallCount.Should().Be(1, "cache hits must not reach Groq");
        sw.Elapsed.TotalMilliseconds.Should().BeLessThan(50, "1,000 cache hits should complete in under 50 ms");
        (sw.Elapsed.TotalMilliseconds / iterations).Should().BeLessThan(0.1);
    }
}
