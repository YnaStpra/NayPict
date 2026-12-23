import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createAuditIntegrityHash,
  verifyAuditIntegrityHash,
} from "@/server/lib/audit";

describe("Signed security audit records", () => {
  const record = {
    id: "audit-1",
    timestamp: "2026-12-22T00:00:00.000Z",
    action: "AUTH_LOGIN_SUCCESS",
    userId: "user-1",
    clientIp: "192.0.2.10",
    severity: "INFO" as const,
    details: { method: "password" },
  };
  const key = "a-distinct-security-audit-integrity-key-32-chars";

  it("verifies unchanged records and rejects modified fields", () => {
    const signature = createAuditIntegrityHash(record, key);
    assert.equal(verifyAuditIntegrityHash(record, signature, key), true);
    assert.equal(
      verifyAuditIntegrityHash(
        { ...record, action: "USER_DELETE" },
        signature,
        key,
      ),
      false,
    );
  });

  it("rejects malformed signatures and short keys", () => {
    assert.equal(
      verifyAuditIntegrityHash(record, "not-a-signature", key),
      false,
    );
    assert.throws(
      () => createAuditIntegrityHash(record, "short"),
      /at least 32/,
    );
  });
});
