import { Hono, Context } from "hono";
import result from '@/server/model/result';
import BizError from '@/server/error/biz-error';
import { photoService } from '@/server/service/photo-service';
import { getUserId } from "@/server/security/context";
import {
  type PhotoAddDirectBo,
  type PhotoAddVideoBo,
  type PhotoBatchEditBo,
  type PhotoDeleteBo,
  type PhotoExistsBo,
  type PhotoListBo,
  type PhotoMultipartAbortBo,
  type PhotoMultipartCompleteBo,
  type PhotoMultipartInitiateBo,
  type PhotoMultipartPartUrlBo,
  type PhotoOnThisDayBo,
  type PhotoPresignedPhotoUploadUrlsBo,
  type PhotoRandomIdListBo,
  type PhotoRecycleBo,
  type PhotoRestoreBo,
  type PhotoRotateBo,
  type PhotoSetAllowDownloadBo,
  type PhotoSetVisibilityBo,
  type PhotoTakenDateListBo,
} from '@/server/entity/bo/photo';
import { downloadRateLimiter, photoDuplicatesRateLimiter, photoListRateLimiter, photoRandomListRateLimiter, uploadRateLimiter } from '@/server/lib/rate-limiter';
import { getClientIp } from '@/server/lib/ip';
import { logSecurityAudit } from '@/server/lib/audit';
import { settingService } from '@/server/service/setting-service';
import { SettingHideGpsEnum } from '@/server/enums/setting-enum';
import { buildContentDisposition } from '@/server/lib/file';
import { sudoService } from '@/server/service/sudo-service';
import { storageService } from '@/server/service/storage-service';
import { buildSignedDownloadUrl, isAllowedStorageRedirectUrl, verifySignedDownloadToken } from '@/server/lib/download-token';
import { isSupportedGpsSanitizationBuffer, stripGpsFromImageBuffer, stripGpsFromOriginalDownload } from '@/server/lib/exif-privacy';
import { userService } from '@/server/service/user-service';
import { UserTypeEnum } from '@/server/enums/user-enum';
import { readOrm } from '@/server/infra/db';
import { fileTab } from '@/server/entity/file';
import { FileTypeEnum } from '@/server/enums/file-enum';
import { and, eq } from 'drizzle-orm';
import {
  parseValidatedJson,
  photoAddDirectRequestSchema,
  photoAddVideoRequestSchema,
  photoBatchEditRequestSchema,
  photoPresignedUploadUrlRequestSchema,
  photoRotateRequestSchema,
  photoSetAllowDownloadRequestSchema,
  photoSetVisibilityRequestSchema,
} from '@/server/lib/request-validation';
import type { HonoEnv } from '../hono/type';

// This module registers photo-related interfaces.

// Helper to apply Edge CDN Caching & Stale-While-Revalidate headers for public visitors
function applyPublicCacheHeaders(c: Context, userId?: string) {
  if (userId) {
    c.header('Cache-Control', 'no-store, private');
  } else {
    c.header('Cache-Control', 'public, max-age=30, s-maxage=60, stale-while-revalidate=86400, stale-if-error=604800');
    c.header('CDN-Cache-Control', 'public, s-maxage=60, stale-while-revalidate=86400');
    c.header('Vary', 'Accept-Encoding, Cookie');
  }
}

// Enforce a rate limiter on an API route and return a 429 response with Retry-After when exceeded.
async function enforceRateLimit(
  c: Context,
  limiter: { consume: (key: string) => Promise<{ allowed: boolean; resetMs: number }> },
  key: string,
  message: string
) {
  const rateLimit = await limiter.consume(key);
  if (!rateLimit.allowed) {
    c.header('Retry-After', String(Math.ceil(rateLimit.resetMs / 1000)));
    return c.json(result.fail(message, 429), 429);
  }
  return null;
}

export function registerPhotoApi(app: Hono<HonoEnv>) {
  // Generate presigned PUT URL for direct-to-storage upload (S3 / Cloudflare R2).
  app.post('/photo/presignedUploadUrl', async (c: Context) => {
    const limited = await enforceRateLimit(c, uploadRateLimiter, getClientIp(c), 'Upload rate limit exceeded. Please try again later.');
    if (limited) return limited;

    const body = await parseValidatedJson(c, photoPresignedUploadUrlRequestSchema, 16 * 1024);
    const data = await photoService.getPresignedUploadUrl(body, getUserId());
    return c.json(result.ok(data));
  });

  // Generate presigned PUT URLs for direct-to-storage photo upload (original, preview, thumbnail).
  app.post('/photo/presignedPhotoUploadUrls', async (c: Context) => {
    const limited = await enforceRateLimit(c, uploadRateLimiter, getClientIp(c), 'Upload rate limit exceeded. Please try again later.');
    if (limited) return limited;

    const body = await c.req.json<PhotoPresignedPhotoUploadUrlsBo>();
    const data = await photoService.getPresignedPhotoUploadUrls(body, getUserId());
    return c.json(result.ok(data));
  });

  // Initiate direct S3 / Cloudflare R2 multipart upload session for large video files.
  app.post('/photo/multipart/initiate', async (c: Context) => {
    const limited = await enforceRateLimit(c, uploadRateLimiter, getClientIp(c), 'Upload rate limit exceeded. Please try again later.');
    if (limited) return limited;

    const body = await c.req.json<PhotoMultipartInitiateBo>();
    const data = await photoService.initiateMultipartUpload(body, getUserId());
    return c.json(result.ok(data));
  });

  // Generate presigned PUT URL for a specific part chunk in multipart upload.
  app.post('/photo/multipart/partUrl', async (c: Context) => {
    const userId = getUserId();
    const limited = await enforceRateLimit(c, photoListRateLimiter, userId || getClientIp(c), 'Upload part rate limit exceeded. Please try again later.');
    if (limited) return limited;

    const body = await c.req.json<PhotoMultipartPartUrlBo>();
    const data = await photoService.getMultipartPartUrl(body, userId);
    return c.json(result.ok(data));
  });

  // Complete an S3 / Cloudflare R2 multipart upload session.
  app.post('/photo/multipart/complete', async (c: Context) => {
    const userId = getUserId();
    const limited = await enforceRateLimit(c, uploadRateLimiter, userId || getClientIp(c), 'Upload rate limit exceeded. Please try again later.');
    if (limited) return limited;

    const body = await c.req.json<PhotoMultipartCompleteBo>();
    const data = await photoService.completeMultipartUpload(body, userId);
    return c.json(result.ok(data));
  });

  // Abort an S3 / Cloudflare R2 multipart upload session.
  app.post('/photo/multipart/abort', async (c: Context) => {
    const userId = getUserId();
    const limited = await enforceRateLimit(c, uploadRateLimiter, userId || getClientIp(c), 'Upload rate limit exceeded. Please try again later.');
    if (limited) return limited;

    const body = await c.req.json<PhotoMultipartAbortBo>();
    const data = await photoService.abortMultipartUpload(body, userId);
    return c.json(result.ok(data));
  });

  // Batch edit photo metadata (visibility, allowDownload, takenTime, GPS location).
  app.post('/photo/batchEdit', async (c: Context) => {
    const userId = getUserId();
    const clientIp = getClientIp(c);
    const limited = await enforceRateLimit(c, uploadRateLimiter, userId || clientIp, 'Rate limit exceeded. Please try again later.');
    if (limited) return limited;

    const body = await parseValidatedJson(c, photoBatchEditRequestSchema, 64 * 1024) as PhotoBatchEditBo;
    await photoService.batchEdit(body, userId);
    logSecurityAudit({
      action: 'PHOTO_BATCH_EDIT',
      userId,
      clientIp,
      details: { count: body.photoIds?.length, visibility: body.visibility, allowDownload: body.allowDownload },
    });
    return c.json(result.ok());
  });

  // Streaming batch edit photo metadata with real-time SSE progress events.
  app.post('/photo/batchEdit/stream', async (c: Context) => {
    const userId = getUserId();
    const clientIp = getClientIp(c);
    const limited = await enforceRateLimit(c, uploadRateLimiter, userId || clientIp, 'Rate limit exceeded. Please try again later.');
    if (limited) return limited;

    const { streamSSE } = await import('hono/streaming');
    const body = await parseValidatedJson(c, photoBatchEditRequestSchema, 64 * 1024) as PhotoBatchEditBo;

    logSecurityAudit({
      action: 'PHOTO_BATCH_EDIT_STREAM',
      userId,
      clientIp,
      details: { count: body.photoIds?.length, visibility: body.visibility, allowDownload: body.allowDownload },
    });

    return streamSSE(c, async (stream) => {
      const total = Array.isArray(body.photoIds) ? body.photoIds.length : 0;
      await stream.writeSSE({
        data: JSON.stringify({ type: 'start', total }),
      });

      await photoService.batchEdit(body, userId);

      await stream.writeSSE({
        data: JSON.stringify({ type: 'complete', total, successCount: total }),
      });
    });
  });

  // Set photo display scope / visibility (Both, Gallery Only, Album Only, Archived).
  app.post('/photo/setVisibility', async (c: Context) => {
    const userId = getUserId();
    const clientIp = getClientIp(c);
    const limited = await enforceRateLimit(c, uploadRateLimiter, userId || clientIp, 'Rate limit exceeded. Please try again later.');
    if (limited) return limited;

    const body = await parseValidatedJson(c, photoSetVisibilityRequestSchema, 64 * 1024) as PhotoSetVisibilityBo;
    await photoService.setVisibility(body, userId);
    logSecurityAudit({
      action: 'PHOTO_SET_VISIBILITY',
      userId,
      clientIp,
      details: { count: body.photoIds?.length, visibility: body.visibility },
    });
    return c.json(result.ok());
  });
  // Query all geotagged photos for the interactive map explorer (RESTful route).
  app.get('/photos/map', async (c: Context) => {
    const userId = getUserId();
    applyPublicCacheHeaders(c, userId);
    const data = await photoService.getMapPhotos(userId);
    return c.json(result.ok(data));
  });

  // Query all geotagged photos for the interactive map explorer (POST route).
  app.post('/photo/map/list', async (c: Context) => {
    const userId = getUserId();
    applyPublicCacheHeaders(c, userId);
    const data = await photoService.getMapPhotos(userId);
    return c.json(result.ok(data));
  });

  // Query all photos without GPS coordinates for Admin geotagging (RESTful route).
  app.get('/photos/untagged', async (c: Context) => {
    const userId = getUserId();
    if (!userId) {
      throw new BizError('auth.failed', 401);
    }
    const data = await photoService.getUntaggedPhotos(userId);
    return c.json(result.ok(data));
  });

  // Rotate a photo physically (or update video rotation orientation) and save as default display.
  app.post('/photo/rotate', async (c: Context) => {
    const userId = getUserId();
    if (!userId) {
      throw new BizError('auth.failed', 401);
    }

    const clientIp = getClientIp(c);
    const rateLimit = await uploadRateLimiter.consume(clientIp);
    if (!rateLimit.allowed) {
      c.header('Retry-After', String(Math.ceil(rateLimit.resetMs / 1000)));
      return c.json(result.fail('Rate limit exceeded. Please try again later.', 429), 429);
    }

    const body = await parseValidatedJson(c, photoRotateRequestSchema, 16 * 1024) as PhotoRotateBo;
    const data = await photoService.rotatePhoto(body, userId);

    logSecurityAudit({
      action: 'PHOTO_ROTATE',
      userId,
      clientIp,
      targetId: body.photoId,
      details: {
        angle: body.angle,
        mode: body.mode ?? 'delta',
        rotation: data.rotation,
        width: data.width,
        height: data.height,
      },
    });

    return c.json(result.ok(data));
  });

  // Query all photos without GPS coordinates for Admin geotagging (POST route).
  app.post('/photo/untagged/list', async (c: Context) => {
    const userId = getUserId();
    if (!userId) {
      throw new BizError('auth.failed', 401);
    }
    const data = await photoService.getUntaggedPhotos(userId);
    return c.json(result.ok(data));
  });

  // Query aggregated inventory summary metrics for Admin Media Management.
  app.get('/photo/inventory/stats', async (c: Context) => {
    const userId = getUserId();
    if (!userId) {
      throw new BizError('auth.failed', 401);
    }
    const data = await photoService.getInventoryStats(userId);
    return c.json(result.ok(data));
  });

  // Parse query parameters or JSON body into PhotoListBo
  const parsePhotoListParams = async (c: Context): Promise<PhotoListBo> => {
    if (c.req.method === 'GET') {
      const q = c.req.query();
      return {
        size: Number(q.size) || 30,
        offset: q.offset ? Number(q.offset) : null,
        cursorPhotoId: q.cursorPhotoId || null,
        cursorTime: q.cursorTime || null,
        startTakenTime: q.startTakenTime || null,
        endTakenTime: q.endTakenTime || null,
        status: q.status !== undefined && q.status !== '' ? Number(q.status) : null,
        albumId: q.albumId || null,
        visibility: q.visibility !== undefined && q.visibility !== '' ? Number(q.visibility) : null,
        shuffle: q.shuffle === 'true',
        sortBy: (q.sortBy as PhotoListBo['sortBy']) || null,
        sortOrder: (q.sortOrder as PhotoListBo['sortOrder']) || null,
        keyword: q.keyword || null,
        allowAllVisibility: q.allowAllVisibility === 'true',
        allowDownload: q.allowDownload !== undefined && q.allowDownload !== '' ? (q.allowDownload === 'true' || q.allowDownload === '1') : null,
        mediaType: (q.mediaType as PhotoListBo['mediaType']) || null,
        locationFilter: (q.locationFilter as PhotoListBo['locationFilter']) || null,
        photoIds: q.photoIds ? (Array.isArray(q.photoIds) ? q.photoIds : q.photoIds.split(',')) : null,
      };
    }
    return c.req.json<PhotoListBo>().catch(() => ({ size: 30 }));
  };

  // Query the photo list by pagination and conditions (supports GET for edge caching).
  const handlePhotoList = async (c: Context) => {
    const userId = getUserId();
    if (!userId) {
      const clientIp = getClientIp(c);
      const rateLimit = await photoListRateLimiter.consume(clientIp);
      if (!rateLimit.allowed) {
        c.header('Retry-After', String(Math.ceil(rateLimit.resetMs / 1000)));
        return c.json(result.fail("Rate limit exceeded. Please wait a moment before loading more photos.", 429), 429);
      }
    }

    applyPublicCacheHeaders(c, userId);
    const body = await parsePhotoListParams(c);
    const data = await photoService.list(body, userId);
    return c.json(result.ok(data));
  };

  app.get('/photo/landing', async (c: Context) => {
    const clientIp = getClientIp(c);
    const rateLimit = await photoListRateLimiter.consume(clientIp);
    if (!rateLimit.allowed) {
      c.header('Retry-After', String(Math.ceil(rateLimit.resetMs / 1000)));
      return c.json(result.fail('Rate limit exceeded. Please wait a moment before loading more photos.', 429), 429);
    }

    const size = Math.max(10, Math.min(100, Number(c.req.query('size')) || 70));
    c.header('Cache-Control', 'public, max-age=0, s-maxage=30, stale-while-revalidate=60');
    c.header('CDN-Cache-Control', 'public, s-maxage=30, stale-while-revalidate=60');
    const data = await photoService.getLandingPhotos(size);
    return c.json(result.ok(data));
  });

  app.get('/photo/list', handlePhotoList);
  app.post('/photo/list', handlePhotoList);

  // Return all photo IDs in random order for client-side random pagination (supports GET for edge caching).
  const handlePhotoRandomIdList = async (c: Context) => {
    const userId = getUserId();
    if (!userId) {
      const clientIp = getClientIp(c);
      const rateLimit = await photoRandomListRateLimiter.consume(clientIp);
      if (!rateLimit.allowed) {
        c.header('Retry-After', String(Math.ceil(rateLimit.resetMs / 1000)));
        return c.json(result.fail("Rate limit exceeded. Please wait a moment before loading random catalog.", 429), 429);
      }
    }

    applyPublicCacheHeaders(c, userId);
    let params: PhotoRandomIdListBo = {};
    if (c.req.method === 'GET') {
      const q = c.req.query();
      params = {
        albumId: q.albumId || null,
        status: q.status !== undefined && q.status !== '' ? Number(q.status) : null,
        visibility: q.visibility !== undefined && q.visibility !== '' ? Number(q.visibility) : null,
        startTakenTime: q.startTakenTime || null,
        endTakenTime: q.endTakenTime || null,
      };
    } else {
      params = await c.req.json<PhotoRandomIdListBo>().catch(() => ({} as PhotoRandomIdListBo));
    }
    const data = await photoService.randomIdList(params, userId);
    return c.json(result.ok(data));
  };

  app.get('/photo/randomIdList', handlePhotoRandomIdList);
  app.post('/photo/randomIdList', handlePhotoRandomIdList);

  // Query photos taken on this day in previous years.
  app.post('/photo/onThisDay', async (c: Context) => {
    const userId = getUserId();
    applyPublicCacheHeaders(c, userId);
    const body = await c.req.json<PhotoOnThisDayBo>().catch(() => ({} as PhotoOnThisDayBo));
    const data = await photoService.onThisDay(body, userId);
    return c.json(result.ok(data));
  });

  app.get('/photo/onThisDay', async (c: Context) => {
    const userId = getUserId();
    applyPublicCacheHeaders(c, userId);
    const month = Number(c.req.query('month')) || undefined;
    const day = Number(c.req.query('day')) || undefined;
    const year = Number(c.req.query('year')) || undefined;
    const tzOffset = Number(c.req.query('tzOffset')) || undefined;
    const data = await photoService.onThisDay({ month, day, year, tzOffset }, userId);
    return c.json(result.ok(data));
  });

  // Count the shooting dates of existing photos by day (supports GET for edge caching and POST for backwards compatibility).
  const handlePhotoTakenDateList = async (c: Context) => {
    const userId = getUserId();
    applyPublicCacheHeaders(c, userId);
    let body: PhotoTakenDateListBo;
    if (c.req.method === 'GET') {
      const q = c.req.query();
      body = {
        albumId: q.albumId || undefined,
        tzOffset: Number(q.tzOffset) || 0,
      };
    } else {
      const parsed = await c.req.json<Partial<PhotoTakenDateListBo>>().catch(() => ({} as Partial<PhotoTakenDateListBo>));
      body = {
        albumId: parsed.albumId,
        tzOffset: typeof parsed.tzOffset === 'number' ? parsed.tzOffset : 0,
      };
    }
    const data = await photoService.takenDateList(body, userId);
    return c.json(result.ok(data));
  };

  app.get('/photo/takenDateList', handlePhotoTakenDateList);
  app.post('/photo/takenDateList', handlePhotoTakenDateList);

  // Download original photo file with full EXIF metadata (Admin) or sanitized GPS (Public with signed token).
  app.get('/photo/download/:id', async (c: Context) => {
    const photoId = c.req.param('id') ?? '';
    const userId = getUserId();
    const clientIp = getClientIp(c);

    const rateLimit = await downloadRateLimiter.consume(`${userId || 'guest'}:${clientIp}`);
    if (!rateLimit.allowed) {
      c.header('Retry-After', String(Math.ceil(rateLimit.resetMs / 1000)));
      return c.json(result.fail('Media download rate limit exceeded. Please wait a moment.', 429), 429);
    }

    let isAdmin = false;
    if (userId) {
      try {
        const user = await userService.getById(userId);
        isAdmin = user?.type === UserTypeEnum.ADMIN;
      } catch {
        isAdmin = false;
      }
    }

    const photo = await photoService.getById(photoId, userId);
    if (!photo) {
      return c.json({ code: 404, error: "NOT_FOUND", message: "Photo not found" }, 404);
    }

    // If not admin, require allowDownload === 1 and a valid short-lived HMAC signed token
    if (!isAdmin) {
      if (photo.allowDownload !== 1) {
        return c.json({
          code: 403,
          error: "FORBIDDEN",
          message: "Media download is restricted to administrators only."
        }, 403, {
          'Cache-Control': 'no-store, private'
        });
      }

      const token = c.req.query('token');
      const exp = c.req.query('exp');
      const [originalFile] = await readOrm
        .select({ key: fileTab.key })
        .from(fileTab)
        .where(and(eq(fileTab.photoId, photoId), eq(fileTab.type, FileTypeEnum.ORIGINAL)))
        .limit(1);

      const tokenCandidates = [originalFile?.key, photo.key, photoId].filter(
        (candidate): candidate is string => Boolean(candidate)
      );
      const tokenValid = tokenCandidates.some((candidate) => verifySignedDownloadToken(candidate, token, exp));
      if (!tokenValid) {
        return c.json({
          code: 403,
          error: "DOWNLOAD_TOKEN_REQUIRED",
          message: "A valid signed download token is required to download this media."
        }, 403, {
          'Cache-Control': 'no-store, private'
        });
      }
    }

    // Serve original uncompressed buffer with EXIF metadata (GPS sanitized for public visitors if configured)
    const photoData = await photoService.getOriginalPhotoBuffer(photoId);
    if (photoData) {
      let finalBuffer = photoData.buffer;
      let finalContentType = photoData.contentType || 'application/octet-stream';
      const setting = await settingService.get();
      const isGpsHidden = setting.hidePublicGps === SettingHideGpsEnum.ENABLE || settingService.isPublicGpsHidden();

      if (!isAdmin && isGpsHidden) {
        if (isSupportedGpsSanitizationBuffer(photoData.buffer)) {
          finalBuffer = stripGpsFromImageBuffer(photoData.buffer, finalContentType);
        } else {
          const sanitizedResult = await stripGpsFromOriginalDownload(photoData.buffer, finalContentType);
          finalBuffer = sanitizedResult.buffer;
          finalContentType = sanitizedResult.contentType;
        }
      }

      logSecurityAudit({
        action: 'PHOTO_DOWNLOAD',
        userId: userId || null,
        clientIp,
        targetId: photoId,
        details: {
          fileName: photoData.fileName || photo.name,
          sizeBytes: finalBuffer.length,
          isAdmin,
        },
      });

      const safeContentType = finalContentType.replace(/[^a-zA-Z0-9_\-\.\+/]/g, '');
      c.header('Content-Type', safeContentType || 'application/octet-stream');
      c.header('Content-Disposition', buildContentDisposition(photoData.fileName || photo.name, 'attachment'));
      c.header('Content-Length', String(finalBuffer.length));
      c.header('Cache-Control', 'private, no-cache');
      c.header('X-Content-Type-Options', 'nosniff');
      return c.body(new Uint8Array(finalBuffer));
    }

    if (photo.key) {
      const target = photo.key.trim();
      const storages = await storageService.getStorageList().catch(() => []);
      const allowedDomains = [
        ...storages.flatMap((s) => [s.domain, s.endpoint]),
        process.env.NEXT_PUBLIC_MEDIA_GATEWAY_URL,
        process.env.R2_MEDIA_GATEWAY_URL,
      ].filter((val): val is string => Boolean(val));

      if (!isAllowedStorageRedirectUrl(target, allowedDomains)) {
        return c.text('Invalid media redirect target', 400);
      }
      return c.redirect(target);
    }

    return c.json({ code: 404, error: "NOT_FOUND", message: "Media file not found" }, 404);
  });

  // Generate a short-lived HMAC signed download URL for authorized visitors or administrators.
  app.post('/photo/download-url', async (c: Context) => {
    const { photoId } = await c.req.json<{ photoId: string }>().catch(() => ({ photoId: '' }));
    if (!photoId?.trim()) {
      return c.json(result.fail('Photo ID is required', 400), 400);
    }

    const userId = getUserId();
    const clientIp = getClientIp(c);
    const rateLimit = await downloadRateLimiter.consume(`${userId || 'guest'}:${clientIp}`);
    if (!rateLimit.allowed) {
      c.header('Retry-After', String(Math.ceil(rateLimit.resetMs / 1000)));
      return c.json(result.fail('Media download rate limit exceeded. Please wait a moment.', 429), 429);
    }

    const photo = await photoService.getById(photoId, userId);
    if (!photo) {
      return c.json({ code: 404, error: "NOT_FOUND", message: "Photo not found" }, 404);
    }

    let isAdmin = false;
    if (userId) {
      try {
        const user = await userService.getById(userId);
        isAdmin = user?.type === UserTypeEnum.ADMIN;
      } catch {
        isAdmin = false;
      }
    }

    if (!isAdmin && photo.allowDownload !== 1) {
      return c.json({
        code: 403,
        error: "DOWNLOAD_PROTECTED",
        message: "Media download is restricted to administrators only."
      }, 403, {
        'Cache-Control': 'no-store, private'
      });
    }

    const [originalFile] = await readOrm
      .select({ key: fileTab.key })
      .from(fileTab)
      .where(and(eq(fileTab.photoId, photoId), eq(fileTab.type, FileTypeEnum.ORIGINAL)))
      .limit(1);

    const targetKey = originalFile?.key || photo.key;
    if (!targetKey) {
      return c.json({ code: 404, error: "NOT_FOUND", message: "Media original file not found" }, 404);
    }

    const signedUrl = buildSignedDownloadUrl(targetKey, 900);
    return c.json(result.ok({ url: signedUrl, photoId, name: photo.name }));
  });

  app.post('/photo/download', async (c: Context) => {
    const { photoId } = await c.req.json<{ photoId: string }>();
    const userId = getUserId();
    const clientIp = getClientIp(c);

    const rateLimit = await downloadRateLimiter.consume(`${userId || 'guest'}:${clientIp}`);
    if (!rateLimit.allowed) {
      c.header('Retry-After', String(Math.ceil(rateLimit.resetMs / 1000)));
      return c.json(result.fail('Media download rate limit exceeded. Please wait a moment.', 429), 429);
    }

    if (!userId) {
      return c.json({
        code: 403,
        error: "FORBIDDEN",
        message: "Media download is restricted to administrators only."
      }, 403, {
        'Cache-Control': 'no-store, private'
      });
    }

    const caller = await userService.getById(userId).catch(() => null);
    if (caller?.type !== UserTypeEnum.ADMIN) {
      return c.json({
        code: 403,
        error: "FORBIDDEN",
        message: "Media download is restricted to administrators only."
      }, 403, {
        'Cache-Control': 'no-store, private'
      });
    }

    const photo = await photoService.getById(photoId, userId);

    if (!photo) {
      return c.json({ code: 404, error: "NOT_FOUND", message: "Photo not found" }, 404);
    }

    logSecurityAudit({
      action: 'PHOTO_DOWNLOAD_INITIATE',
      userId,
      clientIp,
      targetId: photoId,
      details: { photoName: photo.name },
    });

    // Authenticated admin downloads via the download endpoint with complete metadata & filename
    return c.json(result.ok({ url: `/api/photo/download/${photoId}` }));
  });

  // Batch update photo download protection status (Admin only).
  app.post('/photo/setAllowDownload', async (c: Context) => {
    const body = await parseValidatedJson(c, photoSetAllowDownloadRequestSchema, 64 * 1024) as PhotoSetAllowDownloadBo;
    const userId = getUserId();
    await photoService.setAllowDownload(body, userId);
    logSecurityAudit({
      action: 'PHOTO_SET_ALLOW_DOWNLOAD',
      userId,
      clientIp: getClientIp(c),
      details: { count: body.photoIds?.length, allowDownload: body.allowDownload },
    });
    return c.json(result.ok());
  });

  // Upload a single photo.
  app.post('/photo/add', async (c: Context) => {
    const clientIp = getClientIp(c);
    const rateLimit = await uploadRateLimiter.consume(clientIp);
    if (!rateLimit.allowed) {
      c.header('Retry-After', String(Math.ceil(rateLimit.resetMs / 1000)));
      return c.json(result.fail('Upload rate limit exceeded. Please try again later.', 429), 429);
    }

    const data = await photoService.add(await c.req.formData(), getUserId());
    return c.json(result.ok(data));
  });

  // Register a video uploaded via presigned URL with poster derivatives and metadata.
  app.post('/photo/addVideo', async (c: Context) => {
    const clientIp = getClientIp(c);
    const rateLimit = await uploadRateLimiter.consume(clientIp);
    if (!rateLimit.allowed) {
      c.header('Retry-After', String(Math.ceil(rateLimit.resetMs / 1000)));
      return c.json(result.fail('Upload rate limit exceeded. Please try again later.', 429), 429);
    }

    const body = await parseValidatedJson(c, photoAddVideoRequestSchema, 2 * 1024 * 1024) as PhotoAddVideoBo;
    const data = await photoService.addVideo(body, getUserId());
    return c.json(result.ok(data));
  });

  // Register a photo uploaded via direct presigned URLs with derivatives and metadata.
  app.post('/photo/addDirect', async (c: Context) => {
    const clientIp = getClientIp(c);
    const rateLimit = await uploadRateLimiter.consume(clientIp);
    if (!rateLimit.allowed) {
      c.header('Retry-After', String(Math.ceil(rateLimit.resetMs / 1000)));
      return c.json(result.fail('Upload rate limit exceeded. Please try again later.', 429), 429);
    }

    const body = await parseValidatedJson(c, photoAddDirectRequestSchema, 768 * 1024) as PhotoAddDirectBo;
    const data = await photoService.addDirect(body, getUserId());
    return c.json(result.ok(data));
  });

  // Check whether file already exists before uploading.
  app.post('/photo/exists', async (c: Context) => {
    const body = await c.req.json<PhotoExistsBo>();
    const data = await photoService.exists(body, getUserId());
    return c.json(result.ok(data));
  });

  // Move photos to recycle bin.
  app.post('/photo/recycle', async (c: Context) => {
    const body = await c.req.json<PhotoRecycleBo>();
    const userId = getUserId();
    await photoService.recycle(body, userId);
    logSecurityAudit({
      action: 'PHOTO_RECYCLE',
      userId,
      clientIp: getClientIp(c),
      details: { count: body.photoIds?.length },
    });
    return c.json(result.ok());
  });

  // Restore photos from recycle bin.
  app.post('/photo/restore', async (c: Context) => {
    const body = await c.req.json<PhotoRestoreBo>();
    const userId = getUserId();
    await photoService.restore(body, userId);
    logSecurityAudit({
      action: 'PHOTO_RESTORE',
      userId,
      clientIp: getClientIp(c),
      details: { count: body.photoIds?.length },
    });
    return c.json(result.ok());
  });

  // Completely delete photo files and records (Guarded by Administrative Sudo Mode).
  app.post('/photo/delete', async (c: Context) => {
    const userId = getUserId();
    await sudoService.requireSudo(userId);
    const body = await c.req.json<PhotoDeleteBo>();
    await photoService.delete(body, userId);
    logSecurityAudit({
      action: 'PHOTO_DELETE',
      userId,
      clientIp: getClientIp(c),
      details: { count: body.photoIds?.length, photoIdsSample: body.photoIds?.slice(0, 5) },
    });
    return c.json(result.ok());
  });

  // Clean up photo files in recycle bin (Guarded by Administrative Sudo Mode).
  app.post('/photo/clear', async (c: Context) => {
    const userId = getUserId();
    await sudoService.requireSudo(userId);
    await photoService.clear(userId);
    logSecurityAudit({
      action: 'RECYCLE_BIN_CLEAR',
      userId,
      clientIp: getClientIp(c),
    });
    return c.json(result.ok());
  });

  // Auto-detect duplicate photo groups based on visual content / checksum / album (Admin only).
  const checkDuplicatesRateLimit = async (c: Context) => {
    const userId = getUserId();
    const clientIp = getClientIp(c);
    const rateLimit = await photoDuplicatesRateLimiter.consume(`${userId || 'guest'}:${clientIp}`);
    if (!rateLimit.allowed) {
      c.header('Retry-After', String(Math.ceil(rateLimit.resetMs / 1000)));
      return c.json(result.fail('Duplicate scanning rate limit exceeded. Please wait a moment.', 429), 429);
    }
    return null;
  };

  app.post('/photo/duplicates', async (c: Context) => {
    const rateLimitError = await checkDuplicatesRateLimit(c);
    if (rateLimitError) return rateLimitError;
    const { albumId } = await c.req.json<{ albumId?: string }>().catch(() => ({ albumId: undefined }));
    const data = await photoService.findDuplicateGroups(getUserId(), albumId);
    return c.json(result.ok(data));
  });
  app.get('/photo/duplicates', async (c: Context) => {
    const rateLimitError = await checkDuplicatesRateLimit(c);
    if (rateLimitError) return rateLimitError;
    const albumId = c.req.query('albumId');
    const data = await photoService.findDuplicateGroups(getUserId(), albumId);
    return c.json(result.ok(data));
  });
}
