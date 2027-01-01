import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { auditSecretHygiene } from "@/server/lib/secret-hygiene";
import BizError from "@/server/error/biz-error";
import { photoService } from "@/server/service/photo-service";
import {
  createRequestCorrelationId,
  getRequestCorrelationId,
} from "@/server/lib/request-correlation";
import {
  validateImageDimensions,
  shouldQuarantineUpload,
} from "@/server/lib/upload-policy";
import {
  createObjectIntegrityManifest,
  verifyObjectIntegrityManifest,
} from "@/server/lib/object-integrity";
import { verifyLoginToken, createLoginToken } from "@/server/lib/jwt";
import { decryptData, encryptData } from "@/server/lib/crypto";

describe("Extended security controls", () => {
  it("rejects reused and weak production secret domains", () => {
    const report = auditSecretHygiene({
      JWT_SECRET: "a".repeat(32),
      TOTP_ENCRYPTION_KEY: "a".repeat(32),
      BACKUP_ENCRYPTION_KEY: "replace-me",
    });
    assert.deepEqual(report.duplicates[0], [
      "JWT_SECRET",
      "TOTP_ENCRYPTION_KEY",
    ]);
    assert.ok(report.weak.includes("BACKUP_ENCRYPTION_KEY"));
  });

  it("accepts a previous JWT key only for grace verification", async () => {
    const env = process.env as Record<string, string | undefined>;
    const oldNodeEnv = env.NODE_ENV;
    const oldJwtSecret = env.JWT_SECRET;
    const oldPreviousSecret = env.JWT_SECRET_PREVIOUS;
    const oldPreviousExpiry = env.JWT_SECRET_PREVIOUS_EXPIRES_AT;
    const previousSecret = "previous-jwt-secret-1234567890abcdef";
    try {
      env.JWT_SECRET = "current-jwt-secret-1234567890abcdef";
      env.JWT_SECRET_PREVIOUS = previousSecret;
      env.JWT_SECRET_PREVIOUS_EXPIRES_AT = new Date(
        Date.now() + 60_000,
      ).toISOString();
      env.NODE_ENV = "test";
      const token = await createLoginToken("user-1", "device-1", 3);
      assert.equal(typeof token, "string");
      assert.ok(await verifyLoginToken(token));
    } finally {
      for (const [key, value] of Object.entries({
        NODE_ENV: oldNodeEnv,
        JWT_SECRET: oldJwtSecret,
        JWT_SECRET_PREVIOUS: oldPreviousSecret,
        JWT_SECRET_PREVIOUS_EXPIRES_AT: oldPreviousExpiry,
      })) {
        if (value === undefined) delete env[key];
        else env[key] = value;
      }
    }
  });

  it("rejects JWTs signed by a previous key after its grace expiry", async () => {
    const env = process.env as Record<string, string | undefined>;
    const keys = [
      "NODE_ENV",
      "JWT_SECRET",
      "JWT_SECRET_PREVIOUS",
      "JWT_SECRET_PREVIOUS_EXPIRES_AT",
    ] as const;
    const oldValues = Object.fromEntries(keys.map((key) => [key, env[key]]));
    try {
      env.NODE_ENV = "test";
      env.JWT_SECRET = "expiring-jwt-secret-1234567890abcdef";
      delete env.JWT_SECRET_PREVIOUS;
      delete env.JWT_SECRET_PREVIOUS_EXPIRES_AT;
      const token = await createLoginToken(
        "user-expiring",
        "device-expiring",
        1,
      );
      env.JWT_SECRET = "active-jwt-secret-1234567890abcdef";
      env.JWT_SECRET_PREVIOUS = "expiring-jwt-secret-1234567890abcdef";
      env.JWT_SECRET_PREVIOUS_EXPIRES_AT = new Date(
        Date.now() - 1000,
      ).toISOString();
      assert.equal(await verifyLoginToken(token), null);
    } finally {
      for (const [key, value] of Object.entries(oldValues)) {
        if (value === undefined) delete env[key];
        else env[key] = value;
      }
    }
  });

  it("blocks mismatched uploads and rejects unsafe dimensions", () => {
    assert.equal(validateImageDimensions(16384, 16384), false);
    assert.equal(validateImageDimensions(8000, 6000), true);
    assert.equal(
      shouldQuarantineUpload({
        magicValid: false,
        declaredMime: "image/png",
        detectedMime: "text/html",
        size: 100,
      }),
      true,
    );
    assert.equal(
      shouldQuarantineUpload({
        magicValid: true,
        declaredMime: "text/html",
        detectedMime: "image/png",
        size: 100,
      }),
      true,
    );
    assert.equal(
      shouldQuarantineUpload({
        magicValid: true,
        declaredMime: "image/png",
        detectedMime: "image/png",
        size: 100,
      }),
      false,
    );
  });

  it("blocks mismatched client MIME before the file can be stored", async () => {
    const pngHeader = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    const file = new File([pngHeader], "spoofed.png", { type: "text/html" });
    await assert.rejects(
      photoService.readPhotoUpload(file, "upload-user"),
      (error: unknown) =>
        error instanceof BizError &&
        error.message === "photo.uploadQuarantined",
    );
  });

  it("creates and verifies a signed object integrity manifest", () => {
    const env = process.env as Record<string, string | undefined>;
    const previousActive = env.OBJECT_MANIFEST_SECRET;
    const previousGrace = env.OBJECT_MANIFEST_SECRET_PREVIOUS;
    try {
      env.OBJECT_MANIFEST_SECRET = "old-object-manifest-secret-123456";
      delete env.OBJECT_MANIFEST_SECRET_PREVIOUS;
      const params = {
        key: "originals/u/photo.jpg",
        checksum: "abc123",
        size: 1000,
        type: "image/jpeg",
      };
      const manifest = createObjectIntegrityManifest(params);
      env.OBJECT_MANIFEST_SECRET = "new-object-manifest-secret-123456";
      env.OBJECT_MANIFEST_SECRET_PREVIOUS = "old-object-manifest-secret-123456";
      assert.equal(
        verifyObjectIntegrityManifest({ ...params, manifest }),
        true,
      );
      assert.equal(
        verifyObjectIntegrityManifest({
          ...params,
          manifest: `${manifest}tampered`,
        }),
        false,
      );
    } finally {
      if (previousActive === undefined) delete env.OBJECT_MANIFEST_SECRET;
      else env.OBJECT_MANIFEST_SECRET = previousActive;
      if (previousGrace === undefined)
        delete env.OBJECT_MANIFEST_SECRET_PREVIOUS;
      else env.OBJECT_MANIFEST_SECRET_PREVIOUS = previousGrace;
    }
  });

  it("decrypts scoped values with an explicitly configured previous key", async () => {
    const legacyValue = await encryptData(
      "stored-storage-credential",
      "old-storage-key-1234567890",
      { scope: "storage" },
    );
    assert.equal(
      await decryptData(legacyValue, "new-storage-key-1234567890", {
        failClosed: true,
        scope: "storage",
        fallbackSecretKeys: ["old-storage-key-1234567890"],
      }),
      "stored-storage-credential",
    );
  });

  it("creates sanitized request correlation IDs", () => {
    const generated = createRequestCorrelationId("valid.request-id_123");
    assert.match(generated, /^[0-9a-f-]{36}$/);
    assert.notEqual(generated, "valid.request-id_123");
    assert.match(createRequestCorrelationId("<script>"), /^[0-9a-f-]{36}$/);
    assert.equal(getRequestCorrelationId(), undefined);
  });

  it("includes retention, anomaly, SBOM, and correlation wiring in source configuration", () => {
    const root = process.cwd();
    const audit = fs.readFileSync(
      path.join(root, "src/server/lib/audit.ts"),
      "utf8",
    );
    const cron = fs.readFileSync(
      path.join(root, "src/server/api/cron-api.ts"),
      "utf8",
    );
    const session = fs.readFileSync(
      path.join(root, "src/server/service/session-service.ts"),
      "utf8",
    );
    const workflow = fs.readFileSync(
      path.join(root, ".github/workflows/docker-publish.yml"),
      "utf8",
    );
    assert.match(audit, /purgeExpiredSecurityAuditLogs|requestId/);
    assert.match(cron, /purgeExpiredSecurityAuditLogs/);
    assert.match(session, /SESSION_ANOMALY|ANOMALY_REVOKE/);
    assert.match(workflow, /CycloneDX|cyclonedx/);
  });

  it("enforces fail-closed sudo mode by default, derivative presign bounds, CSRF upload header, rate limits, and zero comment runtime DDL", async () => {
    const { sudoService } = await import("@/server/service/sudo-service");
    const { cache } = await import("@/server/infra/cache");
    const origCacheGet = cache.get;
    const env = process.env as Record<string, string | undefined>;
    const oldEnableSudo = env.ENABLE_SUDO_MODE;
    try {
      delete env.ENABLE_SUDO_MODE;
      cache.get = (async () => null) as typeof cache.get;
      await assert.rejects(
        () => sudoService.requireSudo("admin-without-env-toggle"),
        (err: unknown) => err instanceof BizError && err.code === 403 && err.message === "auth.sudoRequired",
      );
    } finally {
      cache.get = origCacheGet;
      if (oldEnableSudo === undefined) delete env.ENABLE_SUDO_MODE;
      else env.ENABLE_SUDO_MODE = oldEnableSudo;
    }

    await assert.rejects(
      () =>
        photoService.getPresignedPhotoUploadUrls(
          {
            filename: "photo.jpg",
            fileType: "image/jpeg",
            checksum: "a".repeat(64),
            previewSize: -1,
          },
          "admin-user",
        ),
      (err: unknown) => err instanceof BizError && err.message === "param.invalid",
    );

    const root = process.cwd();
    const uploadDialog = fs.readFileSync(
      path.join(root, "src/components/photo/photo-upload-dialog.tsx"),
      "utf8",
    );
    const commentService = fs.readFileSync(
      path.join(root, "src/server/service/comment-service.ts"),
      "utf8",
    );
    const webauthnApi = fs.readFileSync(
      path.join(root, "src/server/api/webauthn-api.ts"),
      "utf8",
    );
    const totpApi = fs.readFileSync(
      path.join(root, "src/server/api/totp-api.ts"),
      "utf8",
    );

    assert.match(uploadDialog, /setRequestHeader\(["']X-Requested-With["']/);
    assert.equal(/CREATE TABLE|ALTER TABLE/i.test(commentService), false);
    assert.match(webauthnApi, /enforceWebauthnWriteRateLimit/);
    assert.match(totpApi, /Retry-After/);
  });

  it("enforces fail-closed backup key in production, presign size bounds, strict schemas, 429 Retry-After, and video cleanup", async () => {
    const { backupService } = await import("@/server/service/backup-service");
    const {
      commentAddRequestSchema,
      settingSetRequestSchema,
      photoBatchEditRequestSchema,
    } = await import("@/server/lib/request-validation");

    const env = process.env as Record<string, string | undefined>;
    const oldNodeEnv = env.NODE_ENV;
    const oldBackupKey = env.BACKUP_ENCRYPTION_KEY;
    const oldJwtSecret = env.JWT_SECRET;
    try {
      env.NODE_ENV = "production";
      delete env.BACKUP_ENCRYPTION_KEY;
      env.JWT_SECRET = "prod-jwt-secret-should-not-decrypt-backups-1234";
      await assert.rejects(
        () => backupService.createEncryptedBackup(),
        (err: unknown) => err instanceof BizError && err.message === "backup.secretRequired",
      );
    } finally {
      if (oldNodeEnv === undefined) delete env.NODE_ENV;
      else env.NODE_ENV = oldNodeEnv;
      if (oldBackupKey === undefined) delete env.BACKUP_ENCRYPTION_KEY;
      else env.BACKUP_ENCRYPTION_KEY = oldBackupKey;
      if (oldJwtSecret === undefined) delete env.JWT_SECRET;
      else env.JWT_SECRET = oldJwtSecret;
    }

    await assert.rejects(
      () =>
        photoService.getPresignedUploadUrl(
          { filename: "clip.mp4", fileType: "video/mp4", size: -5 },
          "admin-user",
        ),
      (err: unknown) => err instanceof BizError && err.message === "param.invalid",
    );

    assert.equal(
      commentAddRequestSchema.safeParse({ name: "Alice", content: "Nice shot" }).success,
      false,
    );
    assert.equal(
      settingSetRequestSchema.safeParse({
        syncDelete: 1,
        clearLast: 0,
        photoDedup: 1,
        unexpectedFlag: true,
      }).success,
      false,
    );
    assert.equal(
      photoBatchEditRequestSchema.safeParse({ photoIds: ["p1"], extraField: "x" }).success,
      false,
    );

    const root = process.cwd();
    const photoServiceSrc = fs.readFileSync(
      path.join(root, "src/server/service/photo-service.ts"),
      "utf8",
    );
    const reactionApiSrc = fs.readFileSync(
      path.join(root, "src/server/api/reaction-api.ts"),
      "utf8",
    );
    const locationApiSrc = fs.readFileSync(
      path.join(root, "src/server/api/location-api.ts"),
      "utf8",
    );
    const insightsApiSrc = fs.readFileSync(
      path.join(root, "src/server/api/insights-api.ts"),
      "utf8",
    );
    const cspApiSrc = fs.readFileSync(
      path.join(root, "src/server/api/csp-api.ts"),
      "utf8",
    );
    const commentServiceSrc = fs.readFileSync(
      path.join(root, "src/server/service/comment-service.ts"),
      "utf8",
    );

    assert.match(photoServiceSrc, /cleanupRejectedVideoUpload/);
    assert.match(photoServiceSrc, /verifyUploadedDerivativeObject/);
    assert.match(reactionApiSrc, /Retry-After[\s\S]*429/);
    assert.match(locationApiSrc, /Retry-After[\s\S]*429/);
    assert.match(insightsApiSrc, /Retry-After[\s\S]*429/);
    assert.match(cspApiSrc, /Retry-After[\s\S]*429/);
    assert.match(commentServiceSrc, /new BizError\(['"]comment\.rateLimited['"],\s*429\)/);
  });
});
