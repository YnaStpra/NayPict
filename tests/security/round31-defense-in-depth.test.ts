/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { encryptData, decryptData } from "@/server/lib/crypto";
import { getClientIp } from "@/server/lib/ip";
import { csrfProtection } from "@/server/security/csrf";
import { SYSTEM_PATHS } from "@/server/security/security";
import { TOKEN_COOKIE_MAX_AGE, AUTH_CACHE_TTL } from "@/server/const/global";
import {
  logSecurityAudit,
  getRecentAuditLogs,
  clearMemoryAuditLogs,
} from "@/server/lib/audit";

describe("Round 31 Defense-in-Depth Hardening Suite", () => {
  const origNodeEnv = process.env.NODE_ENV;
  const origVercel = process.env.VERCEL;
  const origCfPages = process.env.CF_PAGES;
  const origTrustProxy = process.env.TRUST_PROXY_HEADERS;

  afterEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = origNodeEnv;
    (process.env as Record<string, string | undefined>).VERCEL = origVercel;
    (process.env as Record<string, string | undefined>).CF_PAGES = origCfPages;
    (process.env as Record<string, string | undefined>).TRUST_PROXY_HEADERS =
      origTrustProxy;
    clearMemoryAuditLogs();
  });

  describe("Item 1: Expanded Sudo Mode Coverage on Account, TOTP, and Storage APIs", () => {
    it("enforces sudoService.requireSudo on /user/add, /user/set, and /user/setUserPassword", () => {
      const userApi = fs.readFileSync(
        path.join(process.cwd(), "src/server/api/user-api.ts"),
        "utf8",
      );
      for (const route of ["/user/add", "/user/set", "/user/setUserPassword"]) {
        const match = new RegExp(`app\\.post\\(["']${route}["']`).exec(userApi);
        assert.ok(match, `${route} must exist`);
        const slice = userApi.slice(match.index, match.index + 300);
        assert.ok(
          slice.includes("sudoService.requireSudo(currentUserId)"),
          `${route} must enforce requireSudo`,
        );
      }
    });

    it("enforces sudoService.requireSudo on /totp/setup, /totp/enable, and /totp/disable", () => {
      const totpApi = fs.readFileSync(
        path.join(process.cwd(), "src/server/api/totp-api.ts"),
        "utf8",
      );
      for (const route of ["/totp/setup", "/totp/enable", "/totp/disable"]) {
        const idx = totpApi.indexOf(`app.post('${route}'`);
        assert.notEqual(idx, -1, `${route} must exist`);
        const slice = totpApi.slice(idx, idx + 300);
        assert.ok(
          slice.includes("sudoService.requireSudo(userId)"),
          `${route} must enforce requireSudo`,
        );
      }
    });

    it("enforces sudoService.requireSudo on /storage/add and /storage/toggleStatus", () => {
      const storageApi = fs.readFileSync(
        path.join(process.cwd(), "src/server/api/storage-api.ts"),
        "utf8",
      );
      for (const route of ["/storage/add", "/storage/toggleStatus"]) {
        const match = new RegExp(`app\\.post\\(["']${route}["']`).exec(storageApi);
        assert.ok(match, `${route} must exist`);
        const slice = storageApi.slice(match.index, match.index + 300);
        assert.ok(
          slice.includes("sudoService.requireSudo"),
          `${route} must enforce requireSudo`,
        );
      }
    });
  });

  describe("Item 2: Automatic CSRF Double-Defense Sync for All SYSTEM_PATHS", () => {
    it("blocks mutating requests to /api/photo/rotate lacking custom header or origin", async () => {
      assert.ok(SYSTEM_PATHS.includes("/photo/rotate"));

      const makeMockCtx = (headers: Record<string, string | undefined>) => ({
        req: {
          method: "POST",
          path: "/api/photo/rotate",
          header: (name: string) => headers[name.toLowerCase()],
        },
      });

      await assert.rejects(
        () =>
          csrfProtection(
            makeMockCtx({ host: "naypict.my.id" }) as any,
            async () => {},
          ),
        (err: any) =>
          err?.code === 403 && err?.message === "csrf.originRequired",
      );

      await assert.rejects(
        () =>
          csrfProtection(
            makeMockCtx({
              host: "naypict.my.id",
              origin: "https://naypict.my.id",
            }) as any,
            async () => {},
          ),
        (err: any) =>
          err?.code === 403 && err?.message === "csrf.invalidHeader",
      );

      let passed = false;
      await csrfProtection(
        makeMockCtx({
          host: "naypict.my.id",
          origin: "https://naypict.my.id",
          "content-type": "application/json",
        }) as any,
        async () => {
          passed = true;
        },
      );
      assert.equal(passed, true);
    });
  });

  describe("Item 3: Durable PostgreSQL Security Audit Log Entity & Expanded Export Cap", () => {
    it("defines security_audit_log Drizzle schema and migration DDL", () => {
      const entitySrc = fs.readFileSync(
        path.join(process.cwd(), "src/server/entity/security-audit.ts"),
        "utf8",
      );
      const schemaSrc = fs.readFileSync(
        path.join(process.cwd(), "src/server/infra/schema.ts"),
        "utf8",
      );
      const migrateSrc = fs.readFileSync(
        path.join(process.cwd(), "src/server/infra/migrate.ts"),
        "utf8",
      );

      assert.match(entitySrc, /pgTable\(\s*['"]security_audit_log['"]/);
      assert.ok(schemaSrc.includes("securityAuditTab"));
      assert.match(
        migrateSrc,
        /CREATE TABLE IF NOT EXISTS "security_audit_log"/,
      );
    });

    it("supports fetching up to 1000 audit records without artificial 100-record truncation", async () => {
      for (let i = 0; i < 160; i++) {
        logSecurityAudit({
          action: `TEST_EVENT_${i}`,
          userId: "admin",
          clientIp: "127.0.0.1",
        });
      }
      const logs = await getRecentAuditLogs({ limit: 1000 });
      assert.equal(logs.length, 160);
    });
  });

  describe("Item 4: CSP Inline Script/Style Elimination & Admin Cache Headers", () => {
    it("externalizes theme-init and paint-worklets scripts and removes style injection from RightClickGuard", () => {
      assert.ok(
        fs.existsSync(path.join(process.cwd(), "public/scripts/theme-init.js")),
      );
      assert.ok(
        fs.existsSync(
          path.join(process.cwd(), "public/scripts/paint-worklets.js"),
        ),
      );

      const layoutSrc = fs.readFileSync(
        path.join(process.cwd(), "src/app/layout.tsx"),
        "utf8",
      );
      assert.ok(layoutSrc.includes('src="/scripts/theme-init.js"'));
      assert.ok(layoutSrc.includes('src="/scripts/paint-worklets.js"'));
      assert.ok(!layoutSrc.includes("CSS.paintWorklet.addModule"));

      const guardSrc = fs.readFileSync(
        path.join(process.cwd(), "src/components/guard/right-click-guard.tsx"),
        "utf8",
      );
      assert.ok(!guardSrc.includes("dangerouslySetInnerHTML"));
      assert.ok(guardSrc.includes("dataset.rightClickGuard"));
    });
  });

  describe("Item 5: HKDF Domain-Separated Encryption (enc:v2) & Session Lifetime", () => {
    it("encrypts with enc:v2 HKDF scope, rejects cross-scope decryption, and stays backward compatible with enc:v1", async () => {
      const masterSecret = "shared-master-secret-at-least-32-chars!!";

      const totpCipher = await encryptData("JBSWY3DPEHPK3PXP", masterSecret, {
        scope: "totp",
      });
      assert.ok(totpCipher.startsWith("enc:v2:"));

      const decryptedTotp = await decryptData(totpCipher, masterSecret, {
        failClosed: true,
        scope: "totp",
      });
      assert.equal(decryptedTotp, "JBSWY3DPEHPK3PXP");

      // Cross-domain key separation: storage scope cannot decrypt totp ciphertext
      await assert.rejects(
        () =>
          decryptData(totpCipher, masterSecret, {
            failClosed: true,
            scope: "storage",
          }),
        /decryption failed/i,
      );

      // Legacy enc:v1 ciphertext still decrypts cleanly even when scope option is provided
      const legacyCipher = await encryptData("legacy-access-key", masterSecret);
      assert.ok(legacyCipher.startsWith("enc:v1:"));
      const decryptedLegacy = await decryptData(legacyCipher, masterSecret, {
        failClosed: true,
        scope: "storage",
      });
      assert.equal(decryptedLegacy, "legacy-access-key");
    });

    it("tightens default token max age to 7 days and idle timeout to 24 hours", () => {
      assert.equal(TOKEN_COOKIE_MAX_AGE, 60 * 60 * 24 * 7);
      assert.equal(AUTH_CACHE_TTL, 60 * 60 * 24 * 7);

      const securitySrc = fs.readFileSync(
        path.join(process.cwd(), "src/server/security/security.ts"),
        "utf8",
      );
      assert.ok(securitySrc.includes("24 * 60 * 60 * 1000"));
    });
  });

  describe("Item 6 & 7: Strict Proxy IP Trust Boundary & SSR Admin Guard", () => {
    it("rejects untrusted x-real-ip and x-forwarded-for in standalone production without proxy flags", () => {
      (process.env as Record<string, string | undefined>).NODE_ENV =
        "production";
      delete process.env.VERCEL;
      delete process.env.CF_PAGES;
      delete process.env.TRUST_PROXY_HEADERS;

      const spoofedCtx = {
        req: {
          header: (name: string) => {
            const l = name.toLowerCase();
            if (l === "x-real-ip") return "1.2.3.4";
            if (l === "x-forwarded-for") return "5.6.7.8";
            return undefined;
          },
        },
      };
      assert.equal(getClientIp(spoofedCtx as any), "unknown");

      // On Vercel production, x-vercel-forwarded-for is trusted
      process.env.VERCEL = "1";
      const vercelCtx = {
        req: {
          header: (name: string) => {
            if (name.toLowerCase() === "x-vercel-forwarded-for")
              return "198.51.100.42";
            return undefined;
          },
        },
      };
      assert.equal(getClientIp(vercelCtx as any), "198.51.100.42");
    });

    it("protects /admin routes with server-side AdminLayout guard and non-cacheable proxy headers", () => {
      const adminLayoutSrc = fs.readFileSync(
        path.join(process.cwd(), "src/app/admin/layout.tsx"),
        "utf8",
      );
      const adminAuthSrc = fs.readFileSync(
        path.join(process.cwd(), "src/lib/admin-auth.ts"),
        "utf8",
      );
      assert.ok(
        adminLayoutSrc.includes("export const dynamic = 'force-dynamic'"),
      );
      assert.ok(adminLayoutSrc.includes("requireAdminLayoutSession"));
      assert.ok(adminAuthSrc.includes("UserTypeEnum.ADMIN"));
      assert.ok(adminAuthSrc.includes("getLoginInfo"));

      const proxySrc = fs.readFileSync(
        path.join(process.cwd(), "src/proxy.ts"),
        "utf8",
      );
      assert.ok(proxySrc.includes('"no-store, private, max-age=0"'));
    });
  });
});
