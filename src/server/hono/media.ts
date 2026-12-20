import crypto from "node:crypto";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import { storage } from "@/server/storage/storage";
import { readOrm } from "@/server/infra/db";
import { photoTab } from "@/server/entity/photo";
import { fileTab } from "@/server/entity/file";
import { albumPhotoTab } from "@/server/entity/album-photo";
import { albumTab } from "@/server/entity/album";
import { and, eq } from "drizzle-orm";
import { contextStorage } from "hono/context-storage";
import { security } from "../security/security";
import { getUserId } from "@/server/security/context";
import { mediaCors } from "@/server/security/cors";
import { buildContentDisposition } from "@/server/lib/file";
import { FileTypeEnum } from "@/server/enums/file-enum";
import {
  PhotoStatusEnum,
  PhotoVisibilityEnum,
} from "@/server/enums/photo-enum";
import BizError from "@/server/error/biz-error";
import { i18nMiddleware, t } from "@/server/i18n";
import { antiHotlink } from "@/server/security/hotlink";
import { botBlocker } from "@/server/security/bot-blocker";
import { userService } from "@/server/service/user-service";
import { UserStatusEnum, UserTypeEnum } from "@/server/enums/user-enum";
import {
  getCachedMediaFile,
  invalidateMediaFileCache,
  setCachedMediaFile,
} from "@/server/lib/media-cache";
import { settingService } from "@/server/service/setting-service";
import { SettingHideGpsEnum } from "@/server/enums/setting-enum";
import {
  isSupportedGpsSanitizationBuffer,
  stripGpsFromImageBuffer,
  stripGpsFromOriginalDownload,
} from "@/server/lib/exif-privacy";
import { verifySignedDownloadToken } from "@/server/lib/download-token";
import { verifyObjectIntegrityManifest } from "@/server/lib/object-integrity";
import { logSecurityAudit } from "@/server/lib/audit";
import { isMediaCacheable } from "@/server/security/media-cache-policy";
import type { HonoEnv } from "./type";

export { invalidateMediaFileCache };

const SAFE_MEDIA_CONTENT_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/gif",
  "image/heic",
  "image/heif",
  "video/mp4",
  "video/webm",
  "video/quicktime",
]);

// This module handles the photo media reading interface, the path is /media/{key}.

const media = new Hono<HonoEnv>();
media.use("*", mediaCors);
media.use("*", botBlocker);
media.use("*", antiHotlink);
media.use("*", contextStorage());
media.use("*", i18nMiddleware);
media.use("*", security);
media.onError((err, c) => {
  if (err instanceof BizError) {
    return c.text(t(err.message), 500);
  }
  console.error(
    "[MEDIA] Request failed:",
    err instanceof Error ? err.message : String(err),
  );
  return c.text("Internal server error", 500);
});

interface CachedMediaFileRow {
  key: string;
  type: number;
  fileType: string | null;
  name: string;
  photoId: string;
  checksum: string | null;
  size: number;
  integrityManifest: string | null;
  storageId: string | null;
  allowDownload: number;
  status: number;
  visibility: number;
}

// Query file and photo information by document key with short-lived in-memory cache for public assets only.
async function getPhotoFile(key: string) {
  const cached = getCachedMediaFile<CachedMediaFileRow>(key);
  if (cached && cached.type !== FileTypeEnum.ORIGINAL) {
    return cached;
  }

  const [row] = await readOrm
    .select({
      key: fileTab.key,
      type: fileTab.type,
      fileType: fileTab.fileType,
      name: photoTab.name,
      photoId: photoTab.photoId,
      checksum: photoTab.checksum,
      size: fileTab.size,
      integrityManifest: fileTab.integrityManifest,
      storageId: photoTab.storageId,
      allowDownload: photoTab.allowDownload,
      status: photoTab.status,
      visibility: photoTab.visibility,
    })
    .from(fileTab)
    .innerJoin(photoTab, eq(fileTab.photoId, photoTab.photoId))
    .where(eq(fileTab.key, key))
    .limit(1);

  // Only cache publicly accessible derivative files (never cache originals, trashed, archived, or ALBUM_ONLY metadata).
  if (
    row &&
    row.type !== FileTypeEnum.ORIGINAL &&
    row.status !== PhotoStatusEnum.DELETE &&
    (row.visibility === PhotoVisibilityEnum.BOTH ||
      row.visibility === PhotoVisibilityEnum.GALLERY_ONLY)
  ) {
    setCachedMediaFile(key, row);
  }

  return row;
}

media.get("*", async (c: Context, next: Next) => {
  if (!c.req.path.startsWith("/media/")) {
    return next();
  }

  const rawKey = c.req.path.slice("/media/".length);
  let key = rawKey;
  try {
    key = decodeURIComponent(rawKey);
  } catch {
    key = rawKey;
  }

  let photoFile = await getPhotoFile(key);
  if (!photoFile?.key && rawKey !== key) {
    photoFile = await getPhotoFile(rawKey);
  }

  if (!photoFile?.key || !photoFile?.storageId) {
    return next();
  }

  const userId = getUserId();
  let isAdmin = false;
  if (userId) {
    try {
      const user = await userService.getById(userId);
      isAdmin = Boolean(
        user &&
        user.status !== UserStatusEnum.DISABLE &&
        user.type === UserTypeEnum.ADMIN,
      );
    } catch {
      isAdmin = false;
    }
  }

  let hasActiveAlbum = true;
  let inArchivedAlbum = false;

  // If photo is in trash / recycled, only allow active administrator to view
  if (photoFile.status === PhotoStatusEnum.DELETE && !isAdmin) {
    return next();
  }

  // If photo is archived, only allow active administrator to view
  if (photoFile.visibility === PhotoVisibilityEnum.ARCHIVED && !isAdmin) {
    return next();
  }

  // Check whether this photo belongs to any archived album across ALL visibilities (BOTH / GALLERY_ONLY / ALBUM_ONLY)
  const [archivedAlbumRel] = await readOrm
    .select({ id: albumPhotoTab.id })
    .from(albumPhotoTab)
    .innerJoin(albumTab, eq(albumTab.albumId, albumPhotoTab.albumId))
    .where(
      and(
        eq(albumPhotoTab.photoId, photoFile.photoId),
        eq(albumTab.isArchived, 1),
      ),
    )
    .limit(1);

  if (archivedAlbumRel) {
    inArchivedAlbum = true;
    if (!isAdmin) {
      return next();
    }
  }

  // If photo is ALBUM_ONLY, query live active album membership (do not mutate cached metadata)
  if (photoFile.visibility === PhotoVisibilityEnum.ALBUM_ONLY) {
    const [activeAlbumRel] = await readOrm
      .select({ id: albumPhotoTab.id })
      .from(albumPhotoTab)
      .innerJoin(albumTab, eq(albumTab.albumId, albumPhotoTab.albumId))
      .where(
        and(
          eq(albumPhotoTab.photoId, photoFile.photoId),
          eq(albumTab.isArchived, 0),
        ),
      )
      .limit(1);

    hasActiveAlbum = Boolean(activeAlbumRel);
    if (!hasActiveAlbum && !isAdmin) {
      return next();
    }
  }

  // Detect if the requested resource is a video
  const isVideo = Boolean(
    photoFile.fileType?.startsWith("video/") ||
    photoFile.name?.match(/\.(mp4|webm|mov|m4v|mkv)$/i) ||
    photoFile.key?.match(/\.(mp4|webm|mov|m4v|mkv)$/i),
  );

  const isDownloadRequested =
    c.req.query("download") === "1" || c.req.query("download") === "true";

  // Server-side Download Protection for ORIGINAL photo requests and explicit original video download requests
  if (
    photoFile.type === FileTypeEnum.ORIGINAL &&
    (!isVideo || isDownloadRequested)
  ) {
    const isPublicDownloadAllowed = photoFile.allowDownload === 1;

    if (!isPublicDownloadAllowed && !isAdmin) {
      return c.json(
        {
          code: 403,
          error: "DOWNLOAD_PROTECTED",
          message: "Media download is restricted to administrators only.",
        },
        403,
        {
          "Cache-Control": "no-store, private",
        },
      );
    }

    // Require short-lived HMAC signed download token for non-admin visitors
    if (isDownloadRequested && !isAdmin) {
      const token = c.req.query("token");
      const exp = c.req.query("exp");
      if (!verifySignedDownloadToken(photoFile.key, token, exp)) {
        return c.json(
          {
            code: 403,
            error: "DOWNLOAD_TOKEN_REQUIRED",
            message:
              "A valid signed download token is required to download this media.",
          },
          403,
          {
            "Cache-Control": "no-store, private",
          },
        );
      }
    }
  }

  if (photoFile.type === FileTypeEnum.ORIGINAL) {
    const stored = await storage.head(photoFile.key, photoFile.storageId);
    const metadataManifest = stored.metadata?.["x-naypict-integrity"];
    const manifest = photoFile.integrityManifest || metadataManifest;
    if (
      manifest &&
      (!photoFile.checksum ||
        stored.size !== photoFile.size ||
        (photoFile.integrityManifest &&
          metadataManifest &&
          photoFile.integrityManifest !== metadataManifest) ||
        !verifyObjectIntegrityManifest({
          key: photoFile.key,
          checksum: photoFile.checksum,
          size: photoFile.size,
          type: photoFile.fileType || "application/octet-stream",
          manifest,
        }))
    ) {
      logSecurityAudit({
        action: "OBJECT_INTEGRITY_FAILED",
        userId,
        targetId: photoFile.photoId,
        details: { key: photoFile.key },
      });
      return c.json(
        {
          code: 502,
          error: "OBJECT_INTEGRITY_FAILED",
          message: "Media integrity verification failed.",
        },
        502,
        { "Cache-Control": "no-store, private" },
      );
    }
  }

  const mediaCacheInput = {
    status: photoFile.status,
    visibility: photoFile.visibility,
    inArchivedAlbum,
    hasActiveAlbum,
    fileType: photoFile.type,
    isVideo,
  };
  const isCacheable = isMediaCacheable(mediaCacheInput);

  // Offload public derivatives and videos to Cloudflare Worker Media Gateway if configured, unless direct streaming is requested.
  // Returning an instant 307 redirect reduces Vercel serverless execution to ~5ms and consumes 0 bytes of Fast Origin Transfer.
  const isDirectRequested =
    c.req.query("direct") === "1" || c.req.header("x-direct-media") === "1";
  const gatewayBase = (
    process.env.NEXT_PUBLIC_MEDIA_GATEWAY_URL ||
    process.env.R2_MEDIA_GATEWAY_URL ||
    ""
  ).replace(/\/+$/, "");
  if (isCacheable && gatewayBase && !isDirectRequested) {
    const encodedKey = photoFile.key
      .split("/")
      .map((segment: string) => encodeURIComponent(segment))
      .join("/");
    const gatewaySecret = process.env.MEDIA_GATEWAY_SECRET;
    let redirectUrl = `${gatewayBase}/${encodedKey}`;
    if (gatewaySecret) {
      const exp = Math.floor(Date.now() / 1000) + 3600; // 1 hour token
      const sig = crypto
        .createHmac("sha256", gatewaySecret)
        .update(`${photoFile.key}:${exp}`)
        .digest("hex");
      redirectUrl += `?token=${sig}&exp=${exp}`;
    }
    return c.redirect(redirectUrl, 307);
  }

  const etag = `W/"${photoFile.key}"`;
  const ifNoneMatch = c.req.header("if-none-match");

  // Fast-path HTTP 304 Not Modified: instantly revalidate cached images/videos with 0 bytes transferred
  if (
    ifNoneMatch &&
    (ifNoneMatch === etag || ifNoneMatch === `"${photoFile.key}"`)
  ) {
    const notModifiedHeaders: Record<string, string> = {
      ETag: etag,
      "Cache-Control": isCacheable
        ? "public, max-age=31536000, immutable"
        : "private, no-store",
      Vary: isCacheable
        ? "Accept, Accept-Encoding"
        : "Cookie, Accept, Accept-Encoding",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox;",
      "X-Frame-Options": "SAMEORIGIN",
    };
    if (isCacheable) {
      notModifiedHeaders["CDN-Cache-Control"] =
        "public, max-age=31536000, immutable";
      notModifiedHeaders["Cloudflare-CDN-Cache-Control"] =
        "public, max-age=31536000, immutable";
    }
    return c.body(null, 304, notModifiedHeaders);
  }

  let shouldStripGps = false;
  if (photoFile.type === FileTypeEnum.ORIGINAL && !isVideo && !isAdmin) {
    const setting = await settingService.get();
    shouldStripGps =
      setting.hidePublicGps === SettingHideGpsEnum.ENABLE ||
      settingService.isPublicGpsHidden();
  }

  const rangeHeader = shouldStripGps ? undefined : c.req.header("range");
  const obj = await storage.get(
    photoFile.key,
    photoFile.storageId,
    rangeHeader,
  );
  const disposition =
    photoFile.type === FileTypeEnum.ORIGINAL
      ? buildContentDisposition(photoFile.name)
      : null;
  const isPartial = Boolean(
    rangeHeader && obj.statusCode === 206 && obj.contentRange,
  );

  const rawContentType = (photoFile.fileType || "")
    .split(";")[0]
    ?.trim()
    .toLowerCase();
  const safeContentType = SAFE_MEDIA_CONTENT_TYPES.has(rawContentType)
    ? rawContentType
    : isVideo
      ? "video/mp4"
      : photoFile.type === FileTypeEnum.ORIGINAL
        ? "application/octet-stream"
        : "image/webp";

  const headers: Record<string, string> = {
    "Content-Type": safeContentType,
    "Cache-Control": isCacheable
      ? "public, max-age=31536000, immutable"
      : "private, no-store",
    ETag: etag,
    Vary: isCacheable
      ? "Accept, Accept-Encoding"
      : "Cookie, Accept, Accept-Encoding",
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox;",
    "X-Frame-Options": "SAMEORIGIN",
  };

  if (isPartial && obj.contentRange) {
    headers["Content-Range"] = obj.contentRange;
  }

  if (isCacheable) {
    // Explicitly instruct Cloudflare Edge CDN to cache derivatives and videos for 1 year so repeat visits bypass Vercel completely
    headers["CDN-Cache-Control"] = "public, max-age=31536000, immutable";
    headers["Cloudflare-CDN-Cache-Control"] =
      "public, max-age=31536000, immutable";
  } else {
    headers["CDN-Cache-Control"] = "no-store";
    headers["Cloudflare-CDN-Cache-Control"] = "no-store";
  }

  // Only attach download disposition for non-video files or when not a partial stream
  if (disposition && !isPartial && !isVideo) {
    headers["Content-Disposition"] = disposition;
  }

  // Privacy Geolocation Sanitization: If public GPS hiding is active, sanitize binary GPS coordinates for non-admin downloads
  if (shouldStripGps && obj.body) {
    let rawBytes: Buffer;
    if (typeof (obj.body as any).transformToByteArray === "function") {
      const arr = await (obj.body as any).transformToByteArray();
      rawBytes = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
    } else if (Buffer.isBuffer(obj.body)) {
      rawBytes = obj.body;
    } else if (obj.body instanceof Uint8Array) {
      rawBytes = Buffer.from(
        obj.body.buffer,
        obj.body.byteOffset,
        obj.body.byteLength,
      );
    } else {
      const arr = await new Response(obj.body as any).arrayBuffer();
      rawBytes = Buffer.from(arr);
    }

    if (isSupportedGpsSanitizationBuffer(rawBytes)) {
      const sanitized = stripGpsFromImageBuffer(
        rawBytes,
        photoFile.fileType || "image/jpeg",
      );
      headers["Content-Length"] = String(sanitized.length);
      return c.body(new Uint8Array(sanitized), 200, headers);
    }
    const sanitizedResult = await stripGpsFromOriginalDownload(
      rawBytes,
      photoFile.fileType || "image/jpeg",
    );
    headers["Content-Type"] = sanitizedResult.contentType;
    headers["Content-Length"] = String(sanitizedResult.buffer.length);
    return c.body(new Uint8Array(sanitizedResult.buffer), 200, headers);
  }

  let responseBody: any = obj.body;
  // Prioritize streaming via web stream for videos and large media to prevent serverless memory bloat
  if (
    obj.body &&
    typeof (obj.body as any).transformToWebStream === "function"
  ) {
    responseBody = (obj.body as any).transformToWebStream();
    if (obj.size > 0) {
      headers["Content-Length"] = String(obj.size);
    }
  } else if (
    obj.body &&
    typeof (obj.body as any).transformToByteArray === "function"
  ) {
    try {
      const bytes = await (obj.body as any).transformToByteArray();
      responseBody = bytes;
      headers["Content-Length"] = String(bytes.byteLength);
    } catch {
      responseBody = obj.body;
      if (obj.size > 0) {
        headers["Content-Length"] = String(obj.size);
      }
    }
  } else if (obj.size > 0) {
    headers["Content-Length"] = String(obj.size);
  }

  const statusCode = isPartial ? 206 : 200;
  return c.body(responseBody, statusCode as any, headers);
});

export { media };
