import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Hono } from "hono";
import { contextStorage } from "hono/context-storage";
import {
  DistributedRateLimiter,
  photoListRateLimiter,
  uploadRateLimiter,
} from "@/server/lib/rate-limiter";
import { auditSecretHygiene } from "@/server/lib/secret-hygiene";
import { registerPhotoApi } from "@/server/api/photo-api";
import type { HonoEnv } from "@/server/hono/type";

const ROOT = process.cwd();

describe("Defense-in-Depth Hardening Round 35 Suite", () => {
  describe("1. DistributedRateLimiter Local Store Memory Cap", () => {
    it("caps distinct in-memory keys under key-floods when Redis and DB are bypassed", async () => {
      const origDb = process.env.DATABASE_URL;
      delete process.env.DATABASE_URL;

      try {
        const limiter = new DistributedRateLimiter({
          name: "flood-cap-test",
          limit: 2,
          windowMs: 60_000,
          maxLocalKeys: 100,
        });

        for (let i = 0; i < 160; i++) {
          const res = await limiter.consume(`ip-198-51-100-${i}`);
          assert.equal(res.allowed, true);
        }

        const internalStore = (
          limiter as unknown as { localStore: Map<string, number[]> }
        ).localStore;
        assert.ok(
          internalStore.size <= 100,
          `Expected localStore size <= 100, got ${internalStore.size}`,
        );
      } finally {
        process.env.DATABASE_URL = origDb;
      }
    });
  });

  describe("2. Photo API Multipart & Batch Mutation Rate Limiting", () => {
    it("returns HTTP 429 with Retry-After on multipart and batch endpoints when limit is exceeded", async () => {
      const origUploadConsume =
        uploadRateLimiter.consume.bind(uploadRateLimiter);
      const origListConsume =
        photoListRateLimiter.consume.bind(photoListRateLimiter);

      uploadRateLimiter.consume = async () => ({
        allowed: false,
        remaining: 0,
        resetMs: 12_500,
        total: 61,
      });
      photoListRateLimiter.consume = async () => ({
        allowed: false,
        remaining: 0,
        resetMs: 5_000,
        total: 241,
      });

      try {
        const app = new Hono<HonoEnv>();
        app.use("*", contextStorage());
        registerPhotoApi(app);

        const endpoints = [
          "/photo/multipart/partUrl",
          "/photo/multipart/complete",
          "/photo/multipart/abort",
          "/photo/batchEdit",
          "/photo/batchEdit/stream",
          "/photo/setVisibility",
        ];

        for (const endpoint of endpoints) {
          const res = await app.request(
            `https://gallery.example.com${endpoint}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({}),
            },
          );
          assert.equal(
            res.status,
            429,
            `${endpoint} should return 429 when rate-limited`,
          );
          assert.ok(
            Number(res.headers.get("retry-after")) >= 1,
            `${endpoint} should include Retry-After header`,
          );
        }
      } finally {
        uploadRateLimiter.consume = origUploadConsume;
        photoListRateLimiter.consume = origListConsume;
      }
    });
  });

  describe("3. Cross-Domain Secret Hygiene Audit", () => {
    it("flags short secrets and cross-domain reuse while passing with distinct 32+ char secrets", () => {
      const weak = auditSecretHygiene({
        JWT_SECRET: "too-short",
        TOTP_ENCRYPTION_KEY: "too-short",
        STORAGE_ENCRYPTION_KEY: "distinct-storage-secret-key-32-chars-min",
      });
      assert.ok(weak.tooShort.includes("JWT_SECRET"));
      assert.ok(weak.tooShort.includes("TOTP_ENCRYPTION_KEY"));
      assert.equal(weak.duplicates.length, 1);
      assert.deepEqual(weak.duplicates[0], [
        "JWT_SECRET",
        "TOTP_ENCRYPTION_KEY",
      ]);

      const placeholders = auditSecretHygiene({ JWT_SECRET: "change-me" });
      assert.deepEqual(placeholders.weak, ["JWT_SECRET"]);

      const strong = auditSecretHygiene({
        JWT_SECRET: "jwt-production-secret-key-32-chars-min",
        TOTP_ENCRYPTION_KEY: "totp-production-secret-key-32-chars-min",
        STORAGE_ENCRYPTION_KEY: "storage-production-secret-32-chars-min",
        MEDIA_GATEWAY_SECRET: "gateway-production-secret-key-32-chars",
      });
      assert.equal(strong.tooShort.length, 0);
      assert.equal(strong.duplicates.length, 0);
      assert.equal(strong.weak.length, 0);
      assert.equal(strong.warnings.length, 0);
    });
  });

  describe("4. Container, Headers & Supply-Chain Hardening", () => {
    it("pins Node Alpine digest, uses COPY --chown, and defines a /api/health HEALTHCHECK in Dockerfile", () => {
      const dockerfile = fs.readFileSync(path.join(ROOT, "Dockerfile"), "utf8");
      assert.match(
        dockerfile,
        /FROM node:22-alpine@sha256:[a-f0-9]{64} AS builder/,
      );
      assert.match(
        dockerfile,
        /FROM node:22-alpine@sha256:[a-f0-9]{64} AS runner/,
      );
      assert.ok(
        dockerfile.includes("COPY --chown=nextjs:nodejs --from=builder"),
      );
      assert.ok(!dockerfile.includes("chown -R nextjs:nodejs /app"));
      assert.ok(
        dockerfile.includes("HEALTHCHECK ") &&
          dockerfile.includes("/api/health"),
      );
    });

    it("drops deprecated Permissions-Policy directives in next.config.ts", () => {
      const nextConfig = fs.readFileSync(
        path.join(ROOT, "next.config.ts"),
        "utf8",
      );
      assert.ok(!nextConfig.includes("interest-cohort"));
      assert.ok(!nextConfig.includes("browsing-topics"));
    });

    it("pins every GitHub Action to a 40-char commit SHA and scans images with Trivy before push", () => {
      const workflows = [
        ".github/workflows/ci-security.yml",
        ".github/workflows/docker-publish.yml",
      ];
      for (const relPath of workflows) {
        const yml = fs.readFileSync(path.join(ROOT, relPath), "utf8");
        const usesMatches = Array.from(yml.matchAll(/uses:\s*([^\s#]+)/g)).map(
          (m) => m[1],
        );
        assert.ok(
          usesMatches.length > 0,
          `${relPath} must declare action uses`,
        );
        for (const ref of usesMatches) {
          assert.match(
            ref,
            /^[^@]+@[a-f0-9]{40}$/,
            `${relPath}: ${ref} must be pinned to a full 40-char SHA`,
          );
        }
      }

      const dockerPublish = fs.readFileSync(
        path.join(ROOT, ".github/workflows/docker-publish.yml"),
        "utf8",
      );
      assert.ok(dockerPublish.includes("aquasecurity/trivy-action@"));
      assert.match(dockerPublish, /severity:\s*["']CRITICAL,HIGH["']/);
      assert.ok(
        dockerPublish.indexOf("trivy-action") <
          dockerPublish.indexOf("docker push"),
      );
    });
  });
});
