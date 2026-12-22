import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  genLegacySha256,
  verifyPasswordDetailed,
} from "@/server/lib/crypto";

describe("Legacy password hash sunset", () => {
  const originalValue = process.env.ALLOW_LEGACY_PASSWORD_HASHES;

  afterEach(() => {
    if (originalValue === undefined) {
      delete process.env.ALLOW_LEGACY_PASSWORD_HASHES;
    } else {
      process.env.ALLOW_LEGACY_PASSWORD_HASHES = originalValue;
    }
  });

  it("keeps migration compatibility enabled unless explicitly disabled", async () => {
    delete process.env.ALLOW_LEGACY_PASSWORD_HASHES;
    const salt = "legacy-test-salt";
    const hash = await genLegacySha256("legacy-password", salt);
    assert.deepEqual(
      await verifyPasswordDetailed("legacy-password", salt, hash),
      { valid: true, needsRehash: true },
    );
  });

  it("rejects legacy hashes after the sunset switch is disabled", async () => {
    process.env.ALLOW_LEGACY_PASSWORD_HASHES = "false";
    const salt = "legacy-test-salt";
    const hash = await genLegacySha256("legacy-password", salt);
    assert.deepEqual(
      await verifyPasswordDetailed("legacy-password", salt, hash),
      { valid: false, needsRehash: false },
    );
  });
});