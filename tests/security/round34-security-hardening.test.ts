import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { sign } from "hono/jwt";
import { createLoginToken, verifyLoginToken } from "@/server/lib/jwt";
import { storageService } from "@/server/service/storage-service";

const ROOT = process.cwd();

describe("Round 34 Security Hardening Suite", () => {
  describe("1. JWT HKDF Key Separation & Mandatory Claims Enforcement", () => {
    it("issues valid tokens via createLoginToken and rejects tokens signed directly with raw JWT_SECRET", async () => {
      const secret =
        process.env.JWT_SECRET || "supersecretfornaypicttests1234567890";
      process.env.JWT_SECRET = secret;

      const valid = await createLoginToken("admin-1", "uuid-1", 2);
      const parsed = await verifyLoginToken(valid);
      assert.ok(parsed);
      assert.strictEqual(parsed.userId, "admin-1");
      assert.strictEqual(parsed.tokenVersion, 2);

      // Even with matching iss/aud/tokenVersion, a signature created with raw JWT_SECRET must fail
      const now = Math.floor(Date.now() / 1000);
      const rawSigned = await sign(
        {
          userId: "admin-1",
          uuid: "uuid-1",
          tokenVersion: 2,
          iss: "naypict",
          aud: "naypict-web",
          iat: now,
          exp: now + 3600,
        },
        secret,
      );
      assert.strictEqual(await verifyLoginToken(rawSigned), null);
    });

    it("strictly requires iss, aud, and integer tokenVersion claims in jwt.ts", () => {
      const jwtSrc = fs.readFileSync(
        path.join(ROOT, "src/server/lib/jwt.ts"),
        "utf8",
      );
      assert.match(jwtSrc, /payload\.iss\s*!==\s*["']naypict["']/);
      assert.match(jwtSrc, /payload\.aud\s*!==\s*["']naypict-web["']/);
      assert.match(
        jwtSrc,
        /typeof\s+payload\.tokenVersion\s*!==\s*["']number["']/,
      );
      assert.ok(jwtSrc.includes("hkdfSync"));
    });

    it("uses keyed HMAC-SHA256 & concurrent consume lock for TOTP backup codes", () => {
      const totpSrc = fs.readFileSync(
        path.join(ROOT, "src/server/service/totp-service.ts"),
        "utf8",
      );
      assert.ok(totpSrc.includes("hashBackupCodeKeyed"));
      assert.ok(totpSrc.includes("totp_backup_consumed_"));
    });
  });

  describe("2. Zero dangerouslySetInnerHTML, Tightened CSP & Persistent CSP Telemetry", () => {
    it("eliminates inline dangerouslySetInnerHTML from layout.tsx and advertises Speculation-Rules header", () => {
      const layoutSrc = fs.readFileSync(
        path.join(ROOT, "src/app/layout.tsx"),
        "utf8",
      );
      const nextConfigSrc = fs.readFileSync(
        path.join(ROOT, "next.config.ts"),
        "utf8",
      );
      const rulesFile = path.join(
        ROOT,
        "public/scripts/speculation-rules.json",
      );

      assert.ok(
        !layoutSrc.includes("dangerouslySetInnerHTML"),
        "layout.tsx must not use dangerouslySetInnerHTML",
      );
      assert.ok(
        fs.existsSync(rulesFile),
        "speculation-rules.json must exist under public/scripts",
      );
      assert.match(nextConfigSrc, /key:\s*["']Speculation-Rules["']/);
      assert.ok(
        !nextConfigSrc.includes("ipwho.is"),
        "CSP connect-src should not expose unused client GeoIP endpoints",
      );
      assert.ok(
        !nextConfigSrc.includes("get.geojs.io"),
        "CSP connect-src should not expose unused client GeoIP endpoints",
      );
      assert.ok(nextConfigSrc.includes("\"worker-src 'self'\""));
    });

    it("persists deduplicated CSP violations via logSecurityAudit in csp-api.ts", () => {
      const cspApiSrc = fs.readFileSync(
        path.join(ROOT, "src/server/api/csp-api.ts"),
        "utf8",
      );
      assert.ok(cspApiSrc.includes("action: 'CSP_VIOLATION'"));
      assert.ok(cspApiSrc.includes("shouldAuditCspViolation"));
    });
  });

  describe("3. Production HTTPS Storage Endpoint & Fail-Closed DNS Check", () => {
    it("rejects plaintext http:// storage endpoints in production", async () => {
      const origEnv = process.env.NODE_ENV;
      (process.env as any).NODE_ENV = "production";
      try {
        await assert.rejects(
          async () => {
            await storageService.add(
              {
                storageId: "insecure-http-1",
                name: "Insecure-Http-Storage",
                type: 1 as any,
                endpoint: "http://s3.us-east-1.amazonaws.com",
              },
              "test-user-id",
            );
          },
          (err: any) => {
            assert.strictEqual(err.message, "storage.invalidUrlProtocol");
            return true;
          },
        );
      } finally {
        (process.env as any).NODE_ENV = origEnv;
      }
    });
  });

  describe("4. Multipart Magic-Byte Inspection & Admin Page Layouts", () => {
    it("verifies completeMultipartUpload checks bytes=0-63 magic bytes and size", () => {
      const photoServiceSrc = fs.readFileSync(
        path.join(ROOT, "src/server/service/photo-service.ts"),
        "utf8",
      );
      const start = photoServiceSrc.indexOf("async completeMultipartUpload(");
      const end = photoServiceSrc.indexOf("async abortMultipartUpload(");
      const body = photoServiceSrc.slice(start, end);

      assert.ok(body.includes("bytes=0-63"));
      assert.ok(body.includes("verifyUploadedHeaderMagicBytes"));
      assert.ok(body.includes("storage.delete(key, params.storageId)"));
    });

    it("protects /comments and /duplicates with server-side requireAdminLayoutSession layouts", () => {
      for (const layoutPath of [
        "src/app/comments/layout.tsx",
        "src/app/duplicates/layout.tsx",
      ]) {
        const src = fs.readFileSync(path.join(ROOT, layoutPath), "utf8");
        assert.ok(
          src.includes("requireAdminLayoutSession"),
          `${layoutPath} must enforce admin session`,
        );
        assert.ok(src.includes("dynamic = 'force-dynamic'"));
      }
    });
  });

  describe("5. WebAuthn Passkey Sudo Mode Elevation", () => {
    it("registers passkey sudo options and verify endpoints under CSRF protection", () => {
      const userApiSrc = fs.readFileSync(
        path.join(ROOT, "src/server/api/user-api.ts"),
        "utf8",
      );
      const webauthnSrc = fs.readFileSync(
        path.join(ROOT, "src/server/service/webauthn-service.ts"),
        "utf8",
      );
      const csrfSrc = fs.readFileSync(
        path.join(ROOT, "src/server/security/csrf.ts"),
        "utf8",
      );

      assert.ok(
        /app\.post\(["']\/user\/sudo\/passkey\/options["']/.test(userApiSrc),
      );
      assert.ok(
        /app\.post\(["']\/user\/sudo\/passkey\/verify["']/.test(userApiSrc),
      );
      assert.ok(webauthnSrc.includes("verifySudoAssertion"));
      assert.ok(webauthnSrc.includes("sudoService.grantSudo(userId)"));
      assert.ok(csrfSrc.includes("'/user/sudo/passkey/verify'"));
    });
  });
});
