import { and, desc, eq, ilike, lt } from "drizzle-orm";
import crypto from "node:crypto";
import { cache } from "@/server/infra/cache";
import { orm, readOrm } from "@/server/infra/db";
import { securityAuditTab } from "@/server/entity/security-audit";
import { getRequestCorrelationId } from "@/server/lib/request-correlation";
import { sendSecurityAuditSink } from "@/server/lib/security-alert";

// This module provides structured security audit logging with durable PostgreSQL append-only persistence and in-memory fallback.

export interface SecurityAuditEntry {
  action: string;
  userId?: string | null;
  clientIp?: string;
  targetId?: string | null;
  requestId?: string;
  details?: Record<string, unknown>;
}

type AuditIntegrityFields = Pick<
  SecurityAuditRecord,
  | "id"
  | "timestamp"
  | "action"
  | "userId"
  | "clientIp"
  | "targetId"
  | "requestId"
  | "severity"
  | "details"
>;

export function createAuditIntegrityHash(
  record: AuditIntegrityFields,
  key: string,
): string {
  if (key.trim().length < 32) {
    throw new Error(
      "SECURITY_AUDIT_INTEGRITY_KEY must be at least 32 characters.",
    );
  }
  const canonicalRecord = JSON.stringify([
    record.id,
    record.timestamp,
    record.action,
    record.userId,
    record.clientIp,
    record.targetId ?? null,
    record.requestId ?? null,
    record.severity,
    record.details ?? null,
  ]);
  return crypto.createHmac("sha256", key).update(canonicalRecord).digest("hex");
}

export function verifyAuditIntegrityHash(
  record: AuditIntegrityFields,
  signature: string | null | undefined,
  key: string,
): boolean {
  if (!signature || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = Buffer.from(createAuditIntegrityHash(record, key), "hex");
  const supplied = Buffer.from(signature, "hex");
  return (
    expected.length === supplied.length &&
    crypto.timingSafeEqual(expected, supplied)
  );
}

export interface SecurityAuditRecord {
  id: string;
  timestamp: string;
  action: string;
  userId: string;
  clientIp: string;
  targetId?: string;
  requestId?: string;
  severity: "INFO" | "WARNING" | "CRITICAL";
  details?: Record<string, unknown>;
  integrityHash?: string;
  integrityValid?: boolean;
}

// Sensitive keys pattern to redact automatically from audit logs
const SENSITIVE_KEY_PATTERN =
  /(password|passwd|secret|token|auth|cookie|session|backupcode|privatekey|apikey|accesskey|credential|signature)/i;

const AUDIT_CACHE_KEY = "security_audit_logs_v1";
const MAX_AUDIT_LOGS = 300;

// In-memory sliding buffer for immediate zero-latency access across serverless executions
let memoryAuditLogs: SecurityAuditRecord[] = [];

// Determine event severity based on security impact
function determineSeverity(action: string): "INFO" | "WARNING" | "CRITICAL" {
  const act = action.toUpperCase();
  if (
    act.includes("FAILED") ||
    act.includes("LOCKOUT") ||
    act.includes("DELETE") ||
    act.includes("CLEAR") ||
    act.includes("RESET") ||
    act.includes("PURGE") ||
    act.includes("BLOCKED")
  ) {
    return "CRITICAL";
  }
  if (
    act.includes("SUDO") ||
    act.includes("PASSWORD") ||
    act.includes("STATUS") ||
    act.includes("REVOKE") ||
    act.includes("BACKUP") ||
    act.includes("ANOMALY") ||
    act.includes("NEW_DEVICE") ||
    act.includes("PASSKEY")
  ) {
    return "WARNING";
  }
  return "INFO";
}

// Recursively redact sensitive authentication and credential values from log details.
export function redactSensitiveDetails(obj: unknown, depth = 0): unknown {
  if (depth > 5 || obj == null) return obj;
  if (typeof obj !== "object") return obj;

  if (Array.isArray(obj)) {
    return obj.map((item) => redactSensitiveDetails(item, depth + 1));
  }

  const redacted: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      redacted[key] = "***REDACTED***";
    } else if (typeof value === "object" && value !== null) {
      redacted[key] = redactSensitiveDetails(value, depth + 1);
    } else {
      redacted[key] = value;
    }
  }
  return redacted;
}

function isDbAuditPersistenceEnabled(): boolean {
  return Boolean(
    process.env.DATABASE_URL &&
    process.env.NODE_ENV !== "test" &&
    !process.argv.includes("--test") &&
    !process.execArgv.includes("--test"),
  );
}

// Format, emit, and store a high-priority structured security audit log entry.
export function logSecurityAudit(entry: SecurityAuditEntry): void {
  try {
    const timestamp = new Date().toISOString();
    const cleanDetails = entry.details
      ? (redactSensitiveDetails(entry.details) as Record<string, unknown>)
      : undefined;

    const record: SecurityAuditRecord = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp,
      action: entry.action,
      userId: entry.userId || "anonymous",
      clientIp: entry.clientIp || "unknown",
      targetId: entry.targetId ?? undefined,
      requestId: entry.requestId || getRequestCorrelationId(),
      severity: determineSeverity(entry.action),
      details: cleanDetails,
    };

    const integrityKey = process.env.SECURITY_AUDIT_INTEGRITY_KEY?.trim();
    if (integrityKey && integrityKey.length >= 32) {
      record.integrityHash = createAuditIntegrityHash(record, integrityKey);
    } else if (
      process.env.REQUIRE_SIGNED_SECURITY_AUDIT?.trim().toLowerCase() === "true"
    ) {
      throw new Error(
        "Signed security audit is required but SECURITY_AUDIT_INTEGRITY_KEY is unavailable.",
      );
    }

    // 1. Maintain in-memory ring buffer
    memoryAuditLogs.unshift(record);
    if (memoryAuditLogs.length > MAX_AUDIT_LOGS) {
      memoryAuditLogs.length = MAX_AUDIT_LOGS;
    }

    // 2. Append durably to PostgreSQL security_audit_log (append-only, no JSON overwrite races)
    if (isDbAuditPersistenceEnabled()) {
      void orm
        .insert(securityAuditTab)
        .values({
          id: record.id,
          timestamp: record.timestamp,
          action: record.action,
          userId: record.userId,
          clientIp: record.clientIp,
          targetId: record.targetId ?? null,
          severity: record.severity,
          requestId: record.requestId ?? null,
          details: cleanDetails ? JSON.stringify(cleanDetails) : null,
          integrityHash: record.integrityHash ?? null,
        })
        .onConflictDoNothing()
        .catch((err) => {
          console.warn(
            "[SECURITY_AUDIT] Failed to persist audit record to PostgreSQL:",
            err instanceof Error ? err.message : String(err),
          );
        });
    }

    if (process.env.SECURITY_AUDIT_SINK_URL?.trim()) {
      if (record.integrityHash) {
        void sendSecurityAuditSink(
          record as unknown as Record<string, unknown>,
          record.integrityHash,
        );
      } else {
        console.warn(
          "[SECURITY-AUDIT] External sink is configured but the record is unsigned; configure SECURITY_AUDIT_INTEGRITY_KEY.",
        );
      }
    }

    // 3. Persist to cache layer asynchronously as secondary warm mirror
    (async () => {
      try {
        const cached = await cache.get<SecurityAuditRecord[]>(AUDIT_CACHE_KEY);
        const existingList = Array.isArray(cached) ? cached : [];
        const mergedMap = new Map<string, SecurityAuditRecord>();
        for (const item of memoryAuditLogs) {
          mergedMap.set(item.id, item);
        }
        for (const item of existingList) {
          if (!mergedMap.has(item.id) && mergedMap.size < MAX_AUDIT_LOGS) {
            mergedMap.set(item.id, item);
          }
        }
        const mergedLogs = Array.from(mergedMap.values())
          .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
          .slice(0, 150);
        await cache.set(AUDIT_CACHE_KEY, mergedLogs, { ttl: 30 * 86400 });
      } catch {}
    })();

    // 4. Emit structured stdout log
    console.info(`[SECURITY_AUDIT] ${JSON.stringify(record)}`);
  } catch (err) {
    console.warn("[SECURITY_AUDIT] Failed to emit audit log:", err);
  }
}

// Retrieve recent audit records with optional filters for administrative forensic review.
export async function getRecentAuditLogs(options?: {
  limit?: number;
  action?: string;
  severity?: string;
}): Promise<SecurityAuditRecord[]> {
  const limit = Math.max(1, Math.min(1000, Number(options?.limit) || 50));
  const mergedMap = new Map<string, SecurityAuditRecord>();

  for (const item of memoryAuditLogs) {
    mergedMap.set(item.id, item);
  }

  // 1. Read authoritative forensic logs from PostgreSQL when configured
  if (isDbAuditPersistenceEnabled()) {
    try {
      const conditions = [];
      if (options?.action?.trim()) {
        conditions.push(
          ilike(
            securityAuditTab.action,
            `%${options.action.trim().toUpperCase()}%`,
          ),
        );
      }
      if (options?.severity?.trim()) {
        conditions.push(
          eq(securityAuditTab.severity, options.severity.trim().toUpperCase()),
        );
      }

      const dbRows = await readOrm
        .select()
        .from(securityAuditTab)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(securityAuditTab.timestamp))
        .limit(limit);

      for (const row of dbRows) {
        let parsedDetails: Record<string, unknown> | undefined;
        if (row.details) {
          try {
            parsedDetails = JSON.parse(row.details) as Record<string, unknown>;
          } catch {
            parsedDetails = undefined;
          }
        }
        const rec: SecurityAuditRecord = {
          id: row.id,
          timestamp: row.timestamp,
          action: row.action,
          userId: row.userId,
          clientIp: row.clientIp,
          targetId: row.targetId ?? undefined,
          requestId: row.requestId ?? undefined,
          severity: (row.severity as SecurityAuditRecord["severity"]) || "INFO",
          details: parsedDetails,
          integrityHash: row.integrityHash ?? undefined,
        };
        const key = process.env.SECURITY_AUDIT_INTEGRITY_KEY?.trim();
        if (rec.integrityHash && key && key.length >= 32) {
          rec.integrityValid = verifyAuditIntegrityHash(
            rec,
            rec.integrityHash,
            key,
          );
        }
        if (!mergedMap.has(rec.id)) {
          mergedMap.set(rec.id, rec);
        }
      }
    } catch {}
  }

  // 2. Fallback merge from cache layer for warm multi-container visibility
  try {
    const cached = await cache.get<SecurityAuditRecord[]>(AUDIT_CACHE_KEY);
    if (cached && Array.isArray(cached) && cached.length > 0) {
      for (const item of cached) {
        if (!mergedMap.has(item.id)) {
          mergedMap.set(item.id, item);
        }
      }
    }
  } catch {}

  let filtered = Array.from(mergedMap.values()).sort(
    (a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp),
  );

  if (options?.action) {
    const act = options.action.trim().toUpperCase();
    filtered = filtered.filter((l) => l.action.toUpperCase().includes(act));
  }
  if (options?.severity) {
    const sev = options.severity.trim().toUpperCase();
    filtered = filtered.filter((l) => l.severity === sev);
  }

  return filtered.slice(0, limit);
}

// Clear in-memory audit logs (used in automated testing)
export function clearMemoryAuditLogs(): void {
  memoryAuditLogs = [];
}

export async function purgeExpiredSecurityAuditLogs(
  retentionDays = Number(process.env.AUDIT_LOG_RETENTION_DAYS) || 90,
): Promise<number> {
  if (!isDbAuditPersistenceEnabled()) return 0;
  const cutoff = new Date(
    Date.now() - Math.max(1, retentionDays) * 86400 * 1000,
  ).toISOString();
  const result = await orm
    .delete(securityAuditTab)
    .where(lt(securityAuditTab.timestamp, cutoff))
    .returning({ id: securityAuditTab.id });
  if (result.length > 0) {
    logSecurityAudit({
      action: "AUDIT_LOG_RETENTION_PURGE",
      details: {
        deletedCount: result.length,
        retentionDays: Math.max(1, retentionDays),
      },
    });
  }
  return result.length;
}
