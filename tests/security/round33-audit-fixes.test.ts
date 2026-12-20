import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { photoService } from "@/server/service/photo-service";
import { albumService } from "@/server/service/album-service";
import { resolveIsAdminUser } from "@/server/lib/admin-role";
import {
  PhotoStatusEnum,
  PhotoVisibilityEnum,
} from "@/server/enums/photo-enum";

const ROOT = process.cwd();

describe("Round 33 Audit Fixes & Access Control Regression Suite", () => {
  describe("1. Photo Catalog Status & Visibility Isolation (Guests & Non-Admin)", () => {
    it("blocks guests from listing Trash (status=DELETE) via photoService.list", async () => {
      const res = await photoService.list(
        { status: PhotoStatusEnum.DELETE, size: 20 },
        undefined,
      );
      assert.deepEqual(res, { list: [], total: 0 });
    });

    it("blocks guests from querying Trash IDs via photoService.randomIdList", async () => {
      const ids = await photoService.randomIdList(
        { status: PhotoStatusEnum.DELETE },
        undefined,
      );
      assert.deepEqual(ids, []);
    });

    it("blocks guests from enumerating standalone ALBUM_ONLY or ARCHIVED photos without album context", async () => {
      const listArchived = await photoService.list(
        { visibility: PhotoVisibilityEnum.ARCHIVED, size: 20 },
        undefined,
      );
      const listAlbumOnly = await photoService.list(
        { visibility: PhotoVisibilityEnum.ALBUM_ONLY, size: 20 },
        undefined,
      );
      const randAlbumOnly = await photoService.randomIdList(
        { visibility: PhotoVisibilityEnum.ALBUM_ONLY },
        undefined,
      );

      assert.deepEqual(listArchived, { list: [], total: 0 });
      assert.deepEqual(listAlbumOnly, { list: [], total: 0 });
      assert.deepEqual(randAlbumOnly, []);
    });

    it("enforces visibility filtering in photoService.list even when photoIds are explicitly provided", () => {
      const src = fs.readFileSync(
        path.join(ROOT, "src/server/service/photo-service.ts"),
        "utf8",
      );
      const compactSource = src.replace(/\s+/g, "");
      assert.ok(
        compactSource.includes(
          "status===PhotoStatusEnum.NORMAL&&(!isAdmin||(!effectiveAllowAllVisibility&&(!params.photoIds||params.photoIds.length===0)))",
        ),
        "photoService.list must enforce visibility filtering for non-admins even when photoIds are specified",
      );
    });
  });

  describe("2. Consistent Role Enforcement (Admin vs Normal User)", () => {
    it("resolveIsAdminUser fails closed for empty or unknown user IDs", async () => {
      assert.strictEqual(await resolveIsAdminUser(undefined), false);
      assert.strictEqual(await resolveIsAdminUser(""), false);
      assert.strictEqual(
        await resolveIsAdminUser("non-existent-normal-user"),
        false,
      );
    });

    it("blocks non-admin / guest access to archived albums via albumService.list", async () => {
      const res = await albumService.list(undefined, 1);
      assert.deepEqual(res, []);
    });

    it("enforces ADMIN check on /media/* restricted assets and POST /photo/download", () => {
      const mediaSrc = fs.readFileSync(
        path.join(ROOT, "src/server/hono/media.ts"),
        "utf8",
      );
      const photoApiSrc = fs.readFileSync(
        path.join(ROOT, "src/server/api/photo-api.ts"),
        "utf8",
      );

      assert.ok(
        mediaSrc.includes(
          "photoFile.status === PhotoStatusEnum.DELETE && !isAdmin",
        ),
      );
      assert.ok(
        mediaSrc.includes(
          "photoFile.visibility === PhotoVisibilityEnum.ARCHIVED && !isAdmin",
        ),
      );
      assert.ok(mediaSrc.includes("!hasActiveAlbum && !isAdmin"));

      const postDownloadSection = photoApiSrc.slice(
        photoApiSrc.indexOf("app.post('/photo/download'"),
      );
      assert.ok(postDownloadSection.includes("UserTypeEnum.ADMIN"));
    });
  });

  describe("3. Video Upload Header Check, Reaction Active-Album Parity & Worker Env Forwarding", () => {
    it("verifies addVideo validates bytes=0-63 magic bytes and reaction-service requires active albums for ALBUM_ONLY", () => {
      const photoServiceSrc = fs.readFileSync(
        path.join(ROOT, "src/server/service/photo-service.ts"),
        "utf8",
      );
      const addVideoIdx = photoServiceSrc.indexOf("async addVideo(");
      const addDirectIdx = photoServiceSrc.indexOf("async addDirect(");
      const addVideoBody = photoServiceSrc.slice(addVideoIdx, addDirectIdx);

      assert.ok(
        addVideoBody.includes("bytes=0-63"),
        "addVideo must inspect leading 64 bytes",
      );
      assert.ok(
        addVideoBody.includes("verifyUploadedHeaderMagicBytes"),
        "addVideo must validate video magic bytes",
      );

      const reactionSrc = fs.readFileSync(
        path.join(ROOT, "src/server/service/reaction-service.ts"),
        "utf8",
      );
      assert.ok(reactionSrc.includes("eq(albumTab.isArchived, 0)"));
    });

    it("verifies workers/media-gateway passes env to isOriginAllowed and isRefererAllowed", () => {
      const workerSrc = fs.readFileSync(
        path.join(ROOT, "workers/media-gateway/src/index.js"),
        "utf8",
      );
      assert.ok(
        workerSrc.includes(
          "isOriginAllowed(requestOrigin, allowedOrigin, env)",
        ),
      );
      assert.ok(
        workerSrc.includes("isRefererAllowed(referer, allowedOrigin, env)"),
      );
    });

    it("verifies all administrative SSR layouts invoke requireAdminLayoutSession()", () => {
      for (const layoutPath of [
        "src/app/admin/layout.tsx",
        "src/app/settings/layout.tsx",
        "src/app/storage/layout.tsx",
        "src/app/trash/layout.tsx",
        "src/app/archive/layout.tsx",
      ]) {
        const content = fs.readFileSync(path.join(ROOT, layoutPath), "utf8");
        assert.ok(
          content.includes("requireAdminLayoutSession"),
          `${layoutPath} must enforce requireAdminLayoutSession`,
        );
        assert.ok(
          content.includes("dynamic = 'force-dynamic'"),
          `${layoutPath} must force dynamic rendering`,
        );
      }
    });
  });
});
