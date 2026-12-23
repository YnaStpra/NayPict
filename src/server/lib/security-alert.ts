import dns from "node:dns/promises";
import { isPrivateOrReservedIp, isValidIp } from "@/server/lib/ip";
import { parseUserAgent } from "@/server/lib/user-agent";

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
  method: "password" | "totp" | "passkey";
}

const PRIVATE_HOSTNAME_SUFFIXES = [
  ".local",
  ".internal",
  ".localhost",
  ".arpa",
];

function isPrivateOrDisallowedIpLiteral(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, "").toLowerCase();

  if (
    clean === "localhost" ||
    clean === "0.0.0.0" ||
    clean === "::" ||
    clean === "::1"
  ) {
    return true;
  }

  return isValidIp(clean) ? isPrivateOrReservedIp(clean) : false;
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

  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    !host.includes(".") ||
    PRIVATE_HOSTNAME_SUFFIXES.some((s) => host.endsWith(s))
  ) {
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
export async function sendSecurityAlertWebhook(
  alert: SecurityAnomalyAlert,
): Promise<boolean> {
  const rawUrl = process.env.SECURITY_ALERT_WEBHOOK_URL;
  if (!rawUrl?.trim()) {
    return false;
  }

  const webhookUrl = validateSecurityWebhookUrl(rawUrl);
  if (!webhookUrl) {
    console.warn(
      "[SECURITY-ALERT] SECURITY_ALERT_WEBHOOK_URL rejected by SSRF guard (requires public HTTPS URL).",
    );
    return false;
  }

  const parsedUa = parseUserAgent(alert.userAgent);
  const appTitle = process.env.TITLE?.trim() || "NayPict";
  const summary =
    `[${appTitle} Security Alert] Unrecognized sign-in for "${alert.username}" via ${alert.method} ` +
    `(IP subnet: ${alert.ipSubnet}, Device: ${parsedUa.label})`;

  const payload = {
    text: summary,
    content: summary,
    event: alert.action,
    severity: "WARNING",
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
    const host = webhookUrl.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!isValidIp(host)) {
      const addresses = await dns.lookup(host, { all: true });
      if (
        !addresses.length ||
        addresses.some((addr) => isPrivateOrReservedIp(addr.address))
      ) {
        console.warn(
          "[SECURITY-ALERT] SECURITY_ALERT_WEBHOOK_URL resolved to disallowed private/internal IP.",
        );
        return false;
      }
    }

    const res = await fetch(webhookUrl.toString(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "NayPict-Security-Monitor/1.0",
      },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
    return res.ok;
  } catch (err) {
    console.warn(
      "[SECURITY-ALERT] Failed to deliver security anomaly webhook:",
      err,
    );
    return false;
  }
}

export async function sendSecurityAuditSink(
  record: Record<string, unknown>,
  signature: string,
): Promise<boolean> {
  const rawUrl = process.env.SECURITY_AUDIT_SINK_URL;
  if (!rawUrl?.trim()) return false;

  const sinkUrl = validateSecurityWebhookUrl(rawUrl);
  if (!sinkUrl) {
    console.warn(
      "[SECURITY-AUDIT] SECURITY_AUDIT_SINK_URL rejected by SSRF guard.",
    );
    return false;
  }

  try {
    const host = sinkUrl.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!isValidIp(host)) {
      const addresses = await dns.lookup(host, { all: true });
      if (
        !addresses.length ||
        addresses.some((address) => isPrivateOrReservedIp(address.address))
      ) {
        console.warn(
          "[SECURITY-AUDIT] SECURITY_AUDIT_SINK_URL resolved to a private/internal IP.",
        );
        return false;
      }
    }

    const response = await fetch(sinkUrl.toString(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "NayPict-Security-Audit/1.0",
        "X-NayPict-Audit-Signature": `sha256=${signature}`,
      },
      body: JSON.stringify(record),
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) {
      console.warn(
        `[SECURITY-AUDIT] External sink returned HTTP ${response.status}.`,
      );
    }
    return response.ok;
  } catch (error) {
    console.warn(
      "[SECURITY-AUDIT] Failed to deliver record to external sink:",
      error,
    );
    return false;
  }
}
