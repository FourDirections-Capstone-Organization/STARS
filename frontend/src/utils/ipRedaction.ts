/**
 * Redacts the last octet/segment of an IP address for privacy in Activity Logs UI.
 * Example: "192.168.100.136" -> "192.168.100.xxxx"
 */
export function redactIpAddress(ip?: string | null): string {
    const raw = (ip ?? '').trim();
    if (!raw) return '—';

    // Handle IPv4-mapped IPv6 addresses like "::ffff:192.168.100.136"
    const normalized = raw.replace(/^::ffff:/i, '');

    // Strip optional port suffix on IPv4 (e.g. "192.168.100.136:54321")
    const ipv4Match = normalized.match(/^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}(?::\d+)?$/);
    if (ipv4Match) {
        return `${ipv4Match[1]}.xxxx`;
    }

    // Handle IPv6 addresses (mask last segment)
    const lastColon = normalized.lastIndexOf(':');
    if (lastColon !== -1) {
        return `${normalized.slice(0, lastColon + 1)}xxxx`;
    }

    // Fallback for any dotted string
    const lastDot = normalized.lastIndexOf('.');
    if (lastDot !== -1) {
        return `${normalized.slice(0, lastDot + 1)}xxxx`;
    }

    return 'xxxx';
}
