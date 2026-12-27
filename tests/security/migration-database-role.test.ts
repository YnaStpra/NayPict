import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveMigrationDatabaseUrl } from "@/server/infra/migrate";

describe("Dedicated database migration role", () => {
  it("prefers the dedicated migration URL when configured", () => {
    assert.equal(
      resolveMigrationDatabaseUrl("runtime-url", " migration-url "),
      "migration-url",
    );
  });

  it("supports legacy fallback until strict mode is enabled", () => {
    assert.equal(resolveMigrationDatabaseUrl("runtime-url"), "runtime-url");
  });

  it("fails closed when strict mode requires a missing migration URL", () => {
    assert.throws(
      () => resolveMigrationDatabaseUrl("runtime-url", undefined, true),
      /MIGRATION_DATABASE_URL is required/,
    );
  });
});
