import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHonoApp } from "../../src/server/hono/hono";
import { FileTypeEnum } from "../../src/server/enums/file-enum";
import {
  PhotoStatusEnum,
  PhotoVisibilityEnum,
} from "../../src/server/enums/photo-enum";
import { isMediaCacheable } from "../../src/server/security/media-cache-policy";

describe("API and media access boundaries", () => {
  it("blocks anonymous requests to a protected Hono route before its handler runs", async () => {
    const app = createHonoApp();
    let handlerReached = false;
    app.get("/setting/test", (c) => {
      handlerReached = true;
      return c.text("private");
    });

    const response = await app.request(
      "https://naypict.example/api/setting/test",
      {
        headers: { "user-agent": "Mozilla/5.0" },
      },
    );

    assert.equal(response.status, 401);
    assert.equal(handlerReached, false);
  });

  it("keeps explicitly public browsing routes available to guests", async () => {
    const app = createHonoApp();
    app.get("/health", (c) => c.json({ status: "ok" }));

    const response = await app.request("https://naypict.example/api/health", {
      headers: { "user-agent": "Mozilla/5.0" },
    });

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "ok" });
  });

  it("only permits public edge caching for eligible media states", () => {
    const publicPreview = {
      status: PhotoStatusEnum.NORMAL,
      visibility: PhotoVisibilityEnum.BOTH,
      inArchivedAlbum: false,
      hasActiveAlbum: true,
      fileType: FileTypeEnum.PREVIEW,
      isVideo: false,
    };

    assert.equal(isMediaCacheable(publicPreview), true);
    assert.equal(
      isMediaCacheable({ ...publicPreview, status: PhotoStatusEnum.DELETE }),
      false,
    );
    assert.equal(
      isMediaCacheable({
        ...publicPreview,
        visibility: PhotoVisibilityEnum.ARCHIVED,
      }),
      false,
    );
    assert.equal(
      isMediaCacheable({ ...publicPreview, inArchivedAlbum: true }),
      false,
    );
    assert.equal(
      isMediaCacheable({
        ...publicPreview,
        visibility: PhotoVisibilityEnum.ALBUM_ONLY,
        hasActiveAlbum: false,
      }),
      false,
    );
    assert.equal(
      isMediaCacheable({
        ...publicPreview,
        visibility: PhotoVisibilityEnum.ALBUM_ONLY,
      }),
      true,
    );
    assert.equal(
      isMediaCacheable({ ...publicPreview, fileType: FileTypeEnum.ORIGINAL }),
      false,
    );
    assert.equal(
      isMediaCacheable({
        ...publicPreview,
        fileType: FileTypeEnum.ORIGINAL,
        isVideo: true,
      }),
      true,
    );
  });
});
