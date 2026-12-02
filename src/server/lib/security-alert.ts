import { parseUserAgent } from '@/server/lib/user-agent';

/**
 * SSRF-hardened security alert webhook dispatcher for unrecognized device/IP logins
 * and critical authentication anomalies.
 */

export interface SecurityAnomalyAlert {
  action: string;
  username: string;
  userId: string;
  clientIp: string;
  ipSubnet: string;
  userAgent: string;
  method: 'password' | 'totp' | 'passkey';
}

const PRIVATE_HOSTNAME_SUFFIXES = ['.local', '.internal', '.localhost', '.arpa'];

function isPrivateOrDisallowedIpLiteral(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, '').toLowerCase();

  if (
    clean === 'localhost' ||
    clean === '0.0.0.0' ||
    clean === '::' ||
    clean === '::1' ||
    clean.startsWith('fc') ||
    clean.startsWith('fd') ||
    clean.startsWith('fe80') ||
    clean.startsWith('::ffff:127.') ||
    clean.startsWith('::ffff:10.') ||
    clean.startsWith('::ffff:169.254.') ||
    clean.startsWith('::ffff:192.168.')
  ) {
    return true;
  }

  const ipv4Match = clean.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [, a, b] = ipv4Match.map(Number);
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Validate webhook destination strictly: HTTPS only, no credentials, no private/loopback/internal hosts.
 */
export function validateSecurityWebhookUrl(rawUrl?: string | null): URL | null {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || !host.includes('.') || PRIVATE_HOSTNAME_SUFFIXES.some((s) => host.endsWith(s))) {
    return null;
  }

  if (isPrivateOrDisallowedIpLiteral(host)) {
    return null;
  }

  return parsed;
}

/**
 * Dispatch an unrecognized-device security alert to the configured external webhook
 * (compatible with Slack, Discord, and generic JSON webhook receivers).
 */
export async function sendSecurityAlertWebhook(alert: SecurityAnomalyAlert): Promise<boolean> {
  const rawUrl = process.env.SECURITY_ALERT_WEBHOOK_URL;
  if (!rawUrl?.trim()) {
    return false;
  }

  const webhookUrl = validateSecurityWebhookUrl(rawUrl);
  if (!webhookUrl) {
    console.warn('[SECURITY-ALERT] SECURITY_ALERT_WEBHOOK_URL rejected by SSRF guard (requires public HTTPS URL).');
    return false;
  }

  const parsedUa = parseUserAgent(alert.userAgent);
  const appTitle = process.env.TITLE?.trim() || 'NayPict';
  const summary =
    `[${appTitle} Security Alert] Unrecognized sign-in for "${alert.username}" via ${alert.method} ` +
    `(IP subnet: ${alert.ipSubnet}, Device: ${parsedUa.label})`;

  const payload = {
    text: summary,
    content: summary,
    event: alert.action,
    severity: 'WARNING',
    username: alert.username,
    userId: alert.userId,
    method: alert.method,
    clientIp: alert.clientIp,
    ipSubnet: alert.ipSubnet,
    device: parsedUa.label,
    userAgent: alert.userAgent.slice(0, 200),
    timestamp: new Date().toISOString(),
  };

  try {
    const res = await fetch(webhookUrl.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'NayPict-Security-Monitor/1.0',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(3000),
    });
    return res.ok;
  } catch (err) {
    console.warn('[SECURITY-ALERT] Failed to deliver security anomaly webhook:', err);
    return false;
  }
}
