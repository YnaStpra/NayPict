import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// Durable append-only forensic security audit log table
export const securityAuditTab = pgTable(
  "security_audit_log",
  {
    id: text("id").primaryKey().notNull(),
    timestamp: timestamp("timestamp", { withTimezone: true, mode: "string" })
      .notNull()
      .default(sql`now()`),
    action: text("action").notNull(),
    userId: text("user_id").notNull(),
    clientIp: text("client_ip").notNull(),
    targetId: text("target_id"),
    severity: text("severity").notNull(),
    requestId: text("request_id"),
    details: text("details"),
    integrityHash: text("integrity_hash"),
  },
  (table) => [
    index("idx_security_audit_timestamp").on(table.timestamp),
    index("idx_security_audit_action").on(table.action),
    index("idx_security_audit_severity").on(table.severity),
  ],
);

export type SecurityAuditRow = typeof securityAuditTab.$inferSelect;
export type SecurityAuditInsert = typeof securityAuditTab.$inferInsert;
