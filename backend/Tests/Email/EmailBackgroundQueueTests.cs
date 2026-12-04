using Backend.Modules.Email;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using Xunit;

namespace Backend.Tests.Email;

public class EmailBackgroundQueueTests
{
    [Fact]
    public async Task EnqueueAsync_DequeueAsync_PreservesItemOrder()
    {
        var queue = new EmailBackgroundQueue(capacity: 10);
        var first = new EmailQueueItem("a@example.com", "Alice", "Title 1", "Body 1");
        var second = new EmailQueueItem("b@example.com", "Bob", "Title 2", "Body 2");

        await queue.EnqueueAsync(first);
        await queue.EnqueueAsync(second);

        var dequeuedFirst = await queue.DequeueAsync(CancellationToken.None);
        var dequeuedSecond = await queue.DequeueAsync(CancellationToken.None);

        Assert.Equal(first, dequeuedFirst);
        Assert.Equal(second, dequeuedSecond);
    }

    [Fact]
    public async Task Worker_DispatchesQueuedEmails_AndIsolatesExceptions()
    {
        var queue = new EmailBackgroundQueue(capacity: 10);
        var emailServiceMock = new Mock<IEmailService>();
        var secondProcessed = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);

        emailServiceMock
            .Setup(s => s.SendTaskNotificationEmailAsync("fail@example.com", "Fail", "T1", "M1"))
            .ThrowsAsync(new InvalidOperationException("Simulated SMTP failure"));

        emailServiceMock
            .Setup(s => s.SendTaskNotificationEmailAsync("ok@example.com", "Ok", "T2", "M2"))
            .Callback(() => secondProcessed.TrySetResult(true))
            .Returns(Task.CompletedTask);

        var services = new ServiceCollection();
        services.AddScoped(_ => emailServiceMock.Object);
        using var provider = services.BuildServiceProvider();

        var worker = new EmailBackgroundWorker(
            queue,
            provider.GetRequiredService<IServiceScopeFactory>(),
            NullLogger<EmailBackgroundWorker>.Instance);

        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        await worker.StartAsync(cts.Token);

        await queue.EnqueueAsync(new EmailQueueItem("fail@example.com", "Fail", "T1", "M1"), cts.Token);
        await queue.EnqueueAsync(new EmailQueueItem("ok@example.com", "Ok", "T2", "M2"), cts.Token);

        var completed = await Task.WhenAny(secondProcessed.Task, Task.Delay(7000, cts.Token));
        Assert.Same(secondProcessed.Task, completed);

        await worker.StopAsync(CancellationToken.None);

        emailServiceMock.Verify(
            s => s.SendTaskNotificationEmailAsync("ok@example.com", "Ok", "T2", "M2"),
            Times.Once);
    }

    [Fact]
    public async Task Worker_DispatchesVerificationAndWelcomeJobs_AndRetriesTransientFailures()
    {
        var queue = new EmailBackgroundQueue(capacity: 10);
        var emailServiceMock = new Mock<IEmailService>();
        var welcomeDone = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        int verificationAttempts = 0;

        emailServiceMock
            .Setup(s => s.SendEmailVerificationAsync("v@example.com", "Val", "tok-1", "https://app/verify"))
            .Returns(() =>
            {
                verificationAttempts++;
                if (verificationAttempts == 1)
                {
                    throw new InvalidOperationException("Transient failure");
                }
                return Task.CompletedTask;
            });

        emailServiceMock
            .Setup(s => s.SendWelcomeEmailAsync("w@example.com", "Wes", "EMP-99", "TempPass!"))
            .Callback(() => welcomeDone.TrySetResult(true))
            .Returns(Task.CompletedTask);

        var services = new ServiceCollection();
        services.AddScoped(_ => emailServiceMock.Object);
        using var provider = services.BuildServiceProvider();

        var worker = new EmailBackgroundWorker(
            queue,
            provider.GetRequiredService<IServiceScopeFactory>(),
            NullLogger<EmailBackgroundWorker>.Instance);

        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        await worker.StartAsync(cts.Token);

        await queue.EnqueueAsync(EmailQueueItem.CreateVerification("v@example.com", "Val", "tok-1", "https://app/verify"), cts.Token);
        await queue.EnqueueAsync(EmailQueueItem.CreateWelcome("w@example.com", "Wes", "EMP-99", "TempPass!"), cts.Token);

        var completed = await Task.WhenAny(welcomeDone.Task, Task.Delay(5000, cts.Token));
        Assert.Same(welcomeDone.Task, completed);

        await worker.StopAsync(CancellationToken.None);

        Assert.Equal(2, verificationAttempts);
        emailServiceMock.Verify(
            s => s.SendWelcomeEmailAsync("w@example.com", "Wes", "EMP-99", "TempPass!"),
            Times.Once);
    }
}
