import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { verifyUploadedHeaderMagicBytes } from "@/server/service/photo-service";
import {
  createSignedDownloadToken,
  isAllowedStorageRedirectUrl,
  verifySignedDownloadToken,
} from "@/server/lib/download-token";
import {
  backupService,
  MAGIC_HEADER_V1,
  MAGIC_HEADER_V2,
} from "@/server/service/backup-service";
import { validateSecurityWebhookUrl } from "@/server/lib/security-alert";
import { resolveWebauthnRpConfig } from "@/server/lib/webauthn-rp";

const ROOT = process.cwd();

describe("Round 32 Security Hardening Suite", () => {
  describe("1. Direct R2 Upload Magic Bytes Validation", () => {
    it("accepts valid image and video binary magic headers", () => {
      const jpeg = Buffer.from([
        0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
      ]);
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const gif = Buffer.from("GIF89a\x01\x00\x01\x00", "binary");
      const webp = Buffer.from("RIFF\x24\x00\x00\x00WEBPVP8 ", "binary");
      const avif = Buffer.concat([
        Buffer.from([0x00, 0x00, 0x00, 0x18]),
        Buffer.from("ftypavif\x00\x00\x00\x00", "ascii"),
      ]);
      const mp4 = Buffer.concat([
        Buffer.from([0x00, 0x00, 0x00, 0x20]),
        Buffer.from("ftypisom\x00\x00\x02\x00", "ascii"),
      ]);
      const webm = Buffer.from([
        0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81,
      ]);

      assert.strictEqual(
        verifyUploadedHeaderMagicBytes(jpeg, "image/jpeg"),
        true,
      );
      assert.strictEqual(
        verifyUploadedHeaderMagicBytes(png, "image/png"),
        true,
      );
      assert.strictEqual(
        verifyUploadedHeaderMagicBytes(gif, "image/gif"),
        true,
      );
      assert.strictEqual(
        verifyUploadedHeaderMagicBytes(webp, "image/webp"),
        true,
      );
      assert.strictEqual(
        verifyUploadedHeaderMagicBytes(avif, "image/avif"),
        true,
      );
      assert.strictEqual(
        verifyUploadedHeaderMagicBytes(mp4, "video/mp4"),
        true,
      );
      assert.strictEqual(
        verifyUploadedHeaderMagicBytes(webm, "video/webm"),
        true,
      );
    });

    it("rejects HTML, SVG, script polyglots, and empty/corrupt headers", () => {
      assert.strictEqual(
        verifyUploadedHeaderMagicBytes(
          Buffer.from("<!DOCTYPE html><script>alert(1)</script>"),
          "image/jpeg",
        ),
        false,
      );
      assert.strictEqual(
        verifyUploadedHeaderMagicBytes(
          Buffer.from(
            '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>',
          ),
          "image/png",
        ),
        false,
      );
      assert.strictEqual(
        verifyUploadedHeaderMagicBytes(
          Buffer.from('<?php system($_GET["c"]); ?>'),
          "image/jpeg",
        ),
        false,
      );
      assert.strictEqual(
        verifyUploadedHeaderMagicBytes(
          Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt "),
          "image/webp",
        ),
        false,
      );
      assert.strictEqual(
        verifyUploadedHeaderMagicBytes(Buffer.from([0xff, 0xd8]), "image/jpeg"),
        false,
      );
    });

    it("enforces bytes=0-63 magic inspection during addDirect & ALBUM_ONLY active album guard in getById", () => {
      const photoServiceSrc = fs.readFileSync(
        path.join(ROOT, "src/server/service/photo-service.ts"),
        "utf8",
      );
      assert.ok(
        photoServiceSrc.includes("bytes=0-63"),
        "addDirect must fetch leading 64 bytes",
      );
      assert.ok(
        photoServiceSrc.includes("verifyUploadedHeaderMagicBytes"),
        "addDirect must validate header magic bytes",
      );
      assert.ok(
        photoServiceSrc.includes(
          "photo.visibility === PhotoVisibilityEnum.ALBUM_ONLY",
        ),
        "getById must enforce ALBUM_ONLY active-album visibility",
      );

      const pageSrc = fs.readFileSync(
        path.join(ROOT, "src/app/photo/[photoId]/page.tsx"),
        "utf8",
      );
      const ogSrc = fs.readFileSync(
        path.join(ROOT, "src/app/photo/[photoId]/opengraph-image.tsx"),
        "utf8",
      );
      assert.ok(
        pageSrc.includes("PhotoVisibilityEnum.ALBUM_ONLY"),
        "Photo metadata page must guard ALBUM_ONLY",
      );
      assert.ok(
        pageSrc.includes("robots: { index: false, follow: false }"),
        "Hidden photo metadata must emit noindex",
      );
      assert.ok(
        ogSrc.includes("PhotoVisibilityEnum.ALBUM_ONLY"),
        "OpenGraph image route must guard ALBUM_ONLY",
      );
      assert.ok(
        !ogSrc.includes("revalidate = 86400"),
        "OpenGraph image must not cache 24h on potentially toggled photos",
      );
    });
  });

  describe("2. Download Token HKDF Separation & Open-Redirect Guard", () => {
    it("uses HKDF domain-separated keys (rejecting tokens signed directly with raw JWT_SECRET)", () => {
      const key = "originals/test-photo.jpg";
      const { token, exp } = createSignedDownloadToken(key, 900);
      assert.strictEqual(verifySignedDownloadToken(key, token, exp), true);

      const rawSecret =
        process.env.DOWNLOAD_SIGNING_SECRET?.trim() ||
        process.env.JWT_SECRET?.trim() ||
        "";
      if (rawSecret) {
        const rawHmacToken = crypto
          .createHmac("sha256", rawSecret)
          .update(`${key}:${exp}`)
          .digest("hex");
        assert.strictEqual(
          verifySignedDownloadToken(key, rawHmacToken, exp),
          false,
          "Raw JWT_SECRET HMAC must not validate against HKDF-derived download key",
        );
      }
    });

    it("restricts download redirect targets strictly to safe relative paths and configured storage hosts", () => {
      const allowed = [
        "https://cdn.example.com",
        "bucket.r2.cloudflarestorage.com",
      ];

      assert.strictEqual(
        isAllowedStorageRedirectUrl("/api/media/photos/a.jpg", allowed),
        true,
      );
      assert.strictEqual(
        isAllowedStorageRedirectUrl(
          "https://cdn.example.com/photos/a.jpg",
          allowed,
        ),
        true,
      );
      assert.strictEqual(
        isAllowedStorageRedirectUrl(
          "https://sub.cdn.example.com/photos/a.jpg",
          allowed,
        ),
        true,
      );

      assert.strictEqual(
        isAllowedStorageRedirectUrl("https://evil.com/payload.exe", allowed),
        false,
      );
      assert.strictEqual(
        isAllowedStorageRedirectUrl(
          "http://cdn.example.com/photos/a.jpg",
          allowed,
        ),
        false,
      );
      assert.strictEqual(
        isAllowedStorageRedirectUrl("//evil.com/a.jpg", allowed),
        false,
      );
      assert.strictEqual(
        isAllowedStorageRedirectUrl("javascript:alert(1)", allowed),
        false,
      );
      assert.strictEqual(
        isAllowedStorageRedirectUrl(
          "https://user:pass@cdn.example.com/a.jpg",
          allowed,
        ),
        false,
      );
      assert.strictEqual(
        isAllowedStorageRedirectUrl(
          "/api/media/a.jpg\r\nLocation: https://evil.com",
          allowed,
        ),
        false,
      );

      const photoApiSrc = fs.readFileSync(
        path.join(ROOT, "src/server/api/photo-api.ts"),
        "utf8",
      );
      assert.ok(
        photoApiSrc.includes("isAllowedStorageRedirectUrl"),
        "photo-api.ts must enforce storage domain redirect allowlist",
      );
    });
  });

  describe("3. Service Worker Cache Isolation", () => {
    it("bypasses sensitive admin pages/APIs, restricts opaque responses, and clears private caches on sign-out", () => {
      const swSrc = fs.readFileSync(path.join(ROOT, "public/sw.js"), "utf8");
      for (const prefix of [
        "/api/setting",
        "/api/storage",
        "/api/backup",
        "/api/totp",
        "/api/webauthn",
        "/api/photo/download",
      ]) {
        assert.ok(swSrc.includes(prefix), `sw.js must bypass ${prefix}`);
      }
      for (const page of [
        "/admin",
        "/settings",
        "/storage",
        "/trash",
        "/login",
      ]) {
        assert.ok(
          swSrc.includes(`'${page}'`),
          `sw.js must bypass admin page ${page}`,
        );
      }
      assert.ok(
        swSrc.includes("if (url.pathname.startsWith('/api/'))"),
        "Uncategorized /api/* must bypass static SW cache",
      );
      assert.ok(
        swSrc.includes("isRecognizedMediaCdnUrl"),
        "Opaque media caching must require recognized CDN hostname",
      );
      assert.ok(
        swSrc.includes("CLEAR_PRIVATE_CACHE"),
        "sw.js must handle CLEAR_PRIVATE_CACHE on logout",
      );
    });
  });

  describe("4. Async HKDF Backup Encryption & Legacy V1 Compatibility", () => {
    it("uses non-blocking async crypto primitives in backup-service.ts", () => {
      const backupSrc = fs.readFileSync(
        path.join(ROOT, "src/server/service/backup-service.ts"),
        "utf8",
      );
      assert.ok(
        !backupSrc.includes("scryptSync"),
        "Must not call blocking crypto.scryptSync",
      );
      assert.ok(
        !backupSrc.includes("gzipSync"),
        "Must not call blocking zlib.gzipSync",
      );
      assert.ok(
        !backupSrc.includes("gunzipSync"),
        "Must not call blocking zlib.gunzipSync",
      );
      assert.ok(
        backupSrc.includes("NAYPICT_BAK_V2"),
        "Must emit NAYPICT_BAK_V2 header",
      );
    });

    it("creates NAYPICT_BAK_V2 backups and decrypts both V2 and legacy V1 snapshots", async () => {
      const prevDb = process.env.DATABASE_URL;
      delete process.env.DATABASE_URL;
      try {
        const res = await backupService.createEncryptedBackup(
          "CustomStrongBackupPass!99",
        );
        assert.ok(
          res.buffer
            .subarray(0, MAGIC_HEADER_V2.length)
            .equals(MAGIC_HEADER_V2),
        );

        const restored = await backupService.readEncryptedBackup(
          res.buffer,
          "CustomStrongBackupPass!99",
        );
        assert.strictEqual(restored.meta.version, 1);

        await assert.rejects(
          () =>
            backupService.readEncryptedBackup(
              res.buffer,
              "WrongPassword123456",
            ),
          /decryptionFailed/,
        );

        // Verify legacy NAYPICT_BAK_V1 payload compatibility
        const legacyPayload = zlib.gzipSync(
          Buffer.from(JSON.stringify({ meta: { legacy: true }, data: {} })),
        );
        const salt = crypto.randomBytes(16);
        const iv = crypto.randomBytes(12);
        const keyV1 = crypto.scryptSync("LegacyStrongPass!12345", salt, 32);
        const cipher = crypto.createCipheriv("aes-256-gcm", keyV1, iv);
        const encrypted = Buffer.concat([
          cipher.update(legacyPayload),
          cipher.final(),
        ]);
        const v1Buf = Buffer.concat([
          MAGIC_HEADER_V1,
          salt,
          iv,
          cipher.getAuthTag(),
          encrypted,
        ]);

        const decodedV1 = await backupService.readEncryptedBackup(
          v1Buf,
          "LegacyStrongPass!12345",
        );
        assert.strictEqual(decodedV1.meta.legacy, true);
      } finally {
        if (prevDb !== undefined) process.env.DATABASE_URL = prevDb;
      }
    });
  });

  describe("5. Login Anomaly Webhook SSRF Guard & WebAuthn Passkey Governance", () => {
    it("enforces strict HTTPS & non-private host checks on webhook URLs", () => {
      assert.ok(
        validateSecurityWebhookUrl(
          "https://hooks.slack.com/services/T000/B000/XXXX",
        ),
      );
      assert.strictEqual(
        validateSecurityWebhookUrl(
          "http://hooks.slack.com/services/T000/B000/XXXX",
        ),
        null,
      );
      assert.strictEqual(
        validateSecurityWebhookUrl("https://localhost:8443/hook"),
        null,
      );
      assert.strictEqual(
        validateSecurityWebhookUrl("https://127.0.0.1/hook"),
        null,
      );
      assert.strictEqual(
        validateSecurityWebhookUrl("https://169.254.169.254/latest/meta-data/"),
        null,
      );
      assert.strictEqual(
        validateSecurityWebhookUrl("https://10.0.0.5/hook"),
        null,
      );
      assert.strictEqual(
        validateSecurityWebhookUrl("https://192.168.1.10/hook"),
        null,
      );
      assert.strictEqual(
        validateSecurityWebhookUrl("https://metadata.internal/hook"),
        null,
      );
      assert.strictEqual(
        validateSecurityWebhookUrl("https://user:pass@hooks.slack.com/hook"),
        null,
      );
    });

    it("never trusts spoofed Host/Origin headers in WebAuthn RP configuration", () => {
      const mockSpoofedContext = {
        req: {
          header: (name: string) => {
            const map: Record<string, string> = {
              origin: "https://evil-phishing.com",
              host: "evil-phishing.com",
              "x-forwarded-host": "evil-phishing.com",
            };
            return map[name.toLowerCase()];
          },
        },
      } as any;

      const resolved = resolveWebauthnRpConfig(mockSpoofedContext);
      assert.notStrictEqual(resolved.rpID, "evil-phishing.com");
      assert.ok(
        resolved.expectedOrigins.every(
          (origin) => !origin.includes("evil-phishing.com"),
        ),
      );
    });

    it("registers WebAuthn admin endpoints under SYSTEM_PATHS, CSRF protection, and Sudo Mode", () => {
      const securitySrc = fs.readFileSync(
        path.join(ROOT, "src/server/security/security.ts"),
        "utf8",
      );
      const csrfSrc = fs.readFileSync(
        path.join(ROOT, "src/server/security/csrf.ts"),
        "utf8",
      );
      const webauthnApiSrc = fs.readFileSync(
        path.join(ROOT, "src/server/api/webauthn-api.ts"),
        "utf8",
      );

      assert.match(securitySrc, /["']\/webauthn\/register["']/);
      assert.match(securitySrc, /["']\/webauthn\/credentials["']/);
      assert.match(securitySrc, /["']\/webauthn\/login["']/);
      assert.match(csrfSrc, /["']\/webauthn\/register\/verify["']/);
      assert.match(csrfSrc, /["']\/webauthn\/credential\/delete["']/);
      assert.ok(webauthnApiSrc.includes("sudoService.requireSudo"));
    });
  });
});
