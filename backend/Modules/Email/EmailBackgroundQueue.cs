using System.Threading.Channels;

namespace Backend.Modules.Email;

public sealed record EmailQueueItem(
    string ToEmail,
    string ToName,
    string Title,
    string Message);

public interface IEmailBackgroundQueue
{
    ValueTask EnqueueAsync(EmailQueueItem item, CancellationToken cancellationToken = default);
    ValueTask<EmailQueueItem> DequeueAsync(CancellationToken cancellationToken);
}

public sealed class EmailBackgroundQueue : IEmailBackgroundQueue
{
    private readonly Channel<EmailQueueItem> _queue;

    public EmailBackgroundQueue(int capacity = 500)
    {
        var options = new BoundedChannelOptions(capacity)
        {
            FullMode = BoundedChannelFullMode.Wait,
            SingleReader = true,
            SingleWriter = false
        };
        _queue = Channel.CreateBounded<EmailQueueItem>(options);
    }

    public ValueTask EnqueueAsync(EmailQueueItem item, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(item);
        return _queue.Writer.WriteAsync(item, cancellationToken);
    }

    public ValueTask<EmailQueueItem> DequeueAsync(CancellationToken cancellationToken)
    {
        return _queue.Reader.ReadAsync(cancellationToken);
    }
}
