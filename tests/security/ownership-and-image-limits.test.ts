import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import BizError from "@/server/error/biz-error";
import { orm } from "@/server/infra/db";
import { albumService } from "@/server/service/album-service";
import { photoService } from "@/server/service/photo-service";
import {
  IMAGE_PROCESSING_CONCURRENCY,
  SHARP_SECURITY_OPTIONS,
} from "@/server/lib/photo-process";

describe("Ownership boundaries and image resource limits", () => {
  it("scopes album rename lookup to the requesting user and skips mutation for a foreign album", async () => {
    const originalSelect = orm.select;
    const originalUpdate = orm.update;
    const albumId = "album-owned-by-another-user";
    const userId = "requesting-user";
    let predicate: SQL | undefined;
    let updateCalled = false;

    orm.select = (() => ({
      from: () => ({
        where: (condition: SQL) => ({
          limit: async () => {
            predicate = condition;
            return [];
          },
        }),
      }),
    })) as unknown as typeof orm.select;
    orm.update = (() => {
      updateCalled = true;
      throw new Error("Foreign album must not be updated");
    }) as unknown as typeof orm.update;

    try {
      await assert.rejects(
        albumService.setName({ albumId, name: "Renamed" }, userId),
        (error: unknown) =>
          error instanceof BizError && error.message === "album.notFound",
      );

      assert.ok(predicate);
      const query = new PgDialect().sqlToQuery(predicate);
      assert.match(query.sql, /album_id/);
      assert.match(query.sql, /user_id/);
      assert.ok(query.params.includes(albumId));
      assert.ok(query.params.includes(userId));
      assert.equal(updateCalled, false);
    } finally {
      orm.select = originalSelect;
      orm.update = originalUpdate;
    }
  });

  it("scopes photo batch edits to the requesting user and skips foreign photo IDs", async () => {
    const originalSelect = orm.select;
    const originalUpdate = orm.update;
    const photoId = "photo-owned-by-another-user";
    const userId = "requesting-user";
    let predicate: SQL | undefined;
    let updateCalled = false;

    orm.select = (() => ({
      from: () => ({
        where: async (condition: SQL) => {
          predicate = condition;
          return [];
        },
      }),
    })) as unknown as typeof orm.select;
    orm.update = (() => {
      updateCalled = true;
      throw new Error("Foreign photo must not be updated");
    }) as unknown as typeof orm.update;

    try {
      await photoService.batchEdit(
        { photoIds: [photoId], allowDownload: true },
        userId,
      );

      assert.ok(predicate);
      const query = new PgDialect().sqlToQuery(predicate);
      assert.match(query.sql, /photo_id/);
      assert.match(query.sql, /user_id/);
      assert.ok(query.params.includes(photoId));
      assert.ok(query.params.includes(userId));
      assert.equal(updateCalled, false);
    } finally {
      orm.select = originalSelect;
      orm.update = originalUpdate;
    }
  });

  it("keeps image decoding bounded while allowing typical high-resolution photos", () => {
    assert.ok(SHARP_SECURITY_OPTIONS.limitInputPixels >= 50_000_000);
    assert.ok(SHARP_SECURITY_OPTIONS.limitInputPixels <= 268_402_689);
    assert.ok(IMAGE_PROCESSING_CONCURRENCY >= 1);
    assert.ok(IMAGE_PROCESSING_CONCURRENCY <= 4);
  });

  it("uses proxy-owned nonce CSP and has no conflicting static CSP header", () => {
    const nextConfig = fs.readFileSync(
      path.join(process.cwd(), "next.config.ts"),
      "utf8",
    );
    assert.doesNotMatch(nextConfig, /key:\s*['"]Content-Security-Policy['"]/);
    assert.doesNotMatch(nextConfig, /script-src[^\n]*unsafe-inline/);
  });

  it("does not allow unpinned third-party workflow actions", () => {
    const workflowDir = path.join(process.cwd(), ".github/workflows");
    for (const file of fs.readdirSync(workflowDir)) {
      if (!file.endsWith(".yml") && !file.endsWith(".yaml")) continue;
      const workflow = fs.readFileSync(path.join(workflowDir, file), "utf8");
      for (const line of workflow.split("\n")) {
        if (!/^\s*-?\s*uses:\s*/.test(line)) continue;
        const match = line.match(/uses:\s*[^@\s]+@([^\s#]+)/);
        assert.ok(
          match,
          `Every workflow uses entry must pin an action: ${file}`,
        );
        assert.match(
          match[1],
          /^[0-9a-f]{40}$/,
          `Action in ${file} must be pinned to a full commit SHA`,
        );
      }
    }
  });
});
