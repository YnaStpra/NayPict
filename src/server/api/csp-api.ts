import { Hono, type Context } from 'hono';
import result from '@/server/model/result';
import { getClientIp } from '@/server/lib/ip';
import { logSecurityAudit } from '@/server/lib/audit';
import { cspReportRateLimiter } from '@/server/lib/rate-limiter';
import type { HonoEnv } from '../hono/type';

// This module captures and processes browser Content Security Policy (CSP) violation reports.
const MAX_CSP_REPORT_BYTES = 32 * 1024; // 32 KB ceiling
const CSP_DEDUP_WINDOW_MS = 5 * 60 * 1000;
const recentCspReports = new Map<string, number>();

function shouldAuditCspViolation(blockedUri: string, directive: string): boolean {
  const now = Date.now();
  if (recentCspReports.size >= 500) {
    const oldest = recentCspReports.keys().next().value;
    if (oldest) recentCspReports.delete(oldest);
  }
  const key = `${directive}|${blockedUri}`;
  const lastSeen = recentCspReports.get(key) ?? 0;
  if (now - lastSeen < CSP_DEDUP_WINDOW_MS) {
    return false;
  }
  recentCspReports.set(key, now);
  return true;
}

export function registerCspApi(app: Hono<HonoEnv>) {
  // Capture and process CSP violation reports sent by user agents.
  app.post('/csp-report', async (c: Context) => {
    // 1. Distributed Rate Limiting to prevent telemetry flooding
    const clientIp = getClientIp(c);
    const rateLimit = await cspReportRateLimiter.consume(clientIp);
    if (!rateLimit.allowed) {
      c.header('Retry-After', String(Math.ceil(rateLimit.resetMs / 1000)));
      return c.json(result.fail('Too many CSP reports', 429), 429);
    }

    // 2. Reject oversized payloads to prevent memory bloat
    const contentLength = Number(c.req.header('content-length') || 0);
    if (contentLength > MAX_CSP_REPORT_BYTES) {
      return c.json(result.fail('Payload too large', 413), 413);
    }

    try {
      const contentType = c.req.header('content-type') || '';
      let reportData: unknown = null;

      if (
        contentType.includes('application/json') ||
        contentType.includes('application/csp-report') ||
        contentType.includes('application/reports+json')
      ) {
        reportData = await c.req.json().catch(() => null);
      } else {
        const text = await c.req.text().catch(() => '');
        if (text && text.length <= MAX_CSP_REPORT_BYTES) {
          try {
            reportData = JSON.parse(text);
          } catch {
            reportData = { raw: text.slice(0, 1024) };
          }
        }
      }

      if (reportData && typeof reportData === 'object') {
        const payload = reportData as Record<string, unknown>;
        const rawReport = payload['csp-report'] || payload.body || payload;
        const cspReport = (rawReport && typeof rawReport === 'object' ? rawReport : {}) as Record<string, unknown>;
        const violatedDirective = String(cspReport?.['violated-directive'] || cspReport?.effectiveDirective || 'unknown').slice(0, 120);
        const blockedUri = String(cspReport?.['blocked-uri'] || cspReport?.blockedURL || 'unknown').slice(0, 240);
        const documentUri = String(cspReport?.['document-uri'] || cspReport?.documentURL || '').slice(0, 200);

        if (shouldAuditCspViolation(blockedUri, violatedDirective)) {
          logSecurityAudit({
            action: 'CSP_VIOLATION',
            clientIp,
            details: {
              violatedDirective,
              blockedUri,
              documentUri,
            },
          });
        }

        if (process.env.NODE_ENV !== 'production') {
          console.warn('[CSP VIOLATION REPORT]', JSON.stringify(cspReport, null, 2));
        }
      }
    } catch {
      // Gracefully swallow telemetry parsing errors without failing the request
    }

    return c.json(result.ok({ received: true }));
  });
}

