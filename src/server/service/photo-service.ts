/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars */
import { and, asc, count, desc, eq, getTableColumns, gt, gte, ilike, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { createId } from '@/server/lib/id';
import { type Photo, photoTab } from '@/server/entity/photo';
import { albumPhotoTab } from '@/server/entity/album-photo';
import { albumTab } from '@/server/entity/album';
import { userTab } from '@/server/entity/user';
import { UserTypeEnum } from '@/server/enums/user-enum';
import { resolveIsAdminUser } from '@/server/lib/admin-role';
import { orm, readOrm } from '@/server/infra/db';
import BizError from '@/server/error/biz-error';
import { storage } from '@/server/storage/storage';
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
import { PHOTO_LIST_PAGE_SIZE, LANDING_PRIORITY_MAX_COUNT } from '@/server/const/global';
import { PhotoStatusEnum, PhotoVisibilityEnum } from '@/server/enums/photo-enum';
import { StorageStatusEnum, StorageTypeOptions } from '@/server/enums/storage-enum';
import { type PageVo } from '@/server/entity/vo/common';
import {
  type PhotoAddResultVo,
  type PhotoDuplicateGroupVo,
  type PhotoExistsVo,
  type PhotoMultipartCompleteVo,
  type PhotoMultipartInitiateVo,
  type PhotoMultipartPartUrlVo,
  type PhotoOnThisDayItemVo,
  type PhotoOnThisDayVo,
  type PhotoPresignedPhotoUploadUrlsVo,
  type PhotoTakenDateVo,
  type PhotoVo,
} from '@/server/entity/vo/photo';
import { type Storage } from '@/server/entity/storage';
import { storageService } from '@/server/service/storage-service';
import { buildContentDisposition, formatFileTimestamp, splitFileName } from '@/server/lib/file';
import { albumService, getArchivedAlbumIds, invalidateAlbumFastPathCache } from '@/server/service/album-service';
import { settingService } from '@/server/service/setting-service';
import { SettingOnThisDayEnum, SettingPhotoDedupEnum, SettingSyncDeleteEnum } from '@/server/enums/setting-enum';
import { formatHttpUrl, toMediaUrl, toProxyMediaUrl } from '@/lib/url';
import { createHash } from 'crypto';
import { fileChecksum } from '@/server/lib/crypto';
import {
  areThumbHashesDuplicate,
  createVisualSignature,
  calculateVisualSimilarity,
  type VisualSignature,
} from '@/server/lib/perceptual-similarity';
import { normalizeRotationAngle, processPhotoImages, rotatePhotoImages } from '@/server/lib/photo-process';
import { scanPhotoBufferForPolyglot, sanitizeFileName } from '@/server/lib/photo-sanitizer';
import { readPhotoExifFromBuffer } from '@/server/lib/photo-exif';
import { type Exif, exifTab } from '@/server/entity/exif';
import { exifService } from '@/server/service/exif-service';
import { buildPhotoKey, buildPreviewKey, buildThumbnailKey } from '@/server/lib/photo-path';
import { type File as PhotoFile, type FileInto, fileTab } from '@/server/entity/file';
import { fileService } from '@/server/service/file-service';
import { invalidateMediaFileCache } from '@/server/lib/media-cache';
import { commentService } from '@/server/service/comment-service';
import { reactionService } from '@/server/service/reaction-service';
import { insightsService } from '@/server/service/insights-service';
import { analyticsService } from '@/server/service/analytics-service';
import { FileTypeEnum } from '@/server/enums/file-enum';
import { syncService } from '@/server/service/sync-service';

// This module handles business related to photo data query.

// Zero-Roundtrip Fast-Path Query Cache for high-traffic public catalog queries (60s TTL)
const publicFastPathCache = new Map<string, { data: PageVo<PhotoVo>; expires: number }>();

function getFastPathCache(key: string): PageVo<PhotoVo> | null {
  const entry = publicFastPathCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expires) {
    publicFastPathCache.delete(key);
    return null;
  }
  return entry.data;
}

function setFastPathCache(key: string, data: PageVo<PhotoVo>, ttlSeconds = 60): void {
  if (publicFastPathCache.size > 300) {
    const oldestKey = publicFastPathCache.keys().next().value;
    if (oldestKey) publicFastPathCache.delete(oldestKey);
  }
  publicFastPathCache.set(key, { data, expires: Date.now() + ttlSeconds * 1000 });
}

// In-memory Fisher-Yates shuffle algorithm: O(N) time, <0.05ms execution in V8
function shuffleArray<T>(array: T[]): T[] {
  const result = [...array];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const temp = result[i];
    result[i] = result[j];
    result[j] = temp;
  }
  return result;
}

// Short-lived in-memory cache for raw random ID query base (30s TTL) to prevent repeated Postgres table scans
const randomIdBaseCache = new Map<string, { pinnedIds: string[]; unpinnedIds: string[]; expires: number }>();

// In-memory fast-path cache for 'On This Day' query results (5-minute TTL)
const onThisDayCache = new Map<string, { data: PhotoOnThisDayVo; expires: number }>();

// In-memory fast-path cache for calendar/timeline date aggregation (60s TTL)
const takenDateCache = new Map<string, { data: PhotoTakenDateVo[]; expires: number }>();

// In-memory fast-path cache for duplicate photo groups (60s TTL)
const duplicateGroupsCache = new Map<string, { data: PhotoDuplicateGroupVo[]; expires: number }>();

// Merge up to LANDING_PRIORITY_MAX_COUNT (30) prioritized photo IDs with randomly sampled filler IDs and shuffle together for landing sessions.
export function mergeLandingPhotoIds(
  priorityIds: string[],
  shuffledPublicIds: string[],
  targetSize: number
): string[] {
  const safeTarget = Math.max(1, targetSize);
  const eligibleSet = new Set(shuffledPublicIds);
  const validPriorityIds: string[] = [];
  const selectedSet = new Set<string>();

  for (const id of priorityIds) {
    if (validPriorityIds.length >= LANDING_PRIORITY_MAX_COUNT) break;
    if (eligibleSet.has(id) && !selectedSet.has(id)) {
      selectedSet.add(id);
      validPriorityIds.push(id);
    }
  }

  const remainingSlots = Math.max(0, safeTarget - validPriorityIds.length);
  const fillers: string[] = [];
  for (const id of shuffledPublicIds) {
    if (fillers.length >= remainingSlots) break;
    if (!selectedSet.has(id)) {
      selectedSet.add(id);
      fillers.push(id);
    }
  }

  return shuffleArray([...validPriorityIds, ...fillers]);
}

export function invalidatePhotoFastPathCache(): void {
  publicFastPathCache.clear();
  randomIdBaseCache.clear();
  onThisDayCache.clear();
  takenDateCache.clear();
  duplicateGroupsCache.clear();
  invalidateMediaFileCache();
}

const ALLOWED_UPLOAD_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/heic',
  'image/heif',
  'image/tiff',
  'image/bmp',
  'image/jxl',
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-m4v',
  'video/x-matroska',
  'video/ogg',
]);

const ALLOWED_THUMBNAIL_MIMES = new Set([
  'image/avif',
  'image/webp',
  'image/jpeg',
  'image/png',
]);

const ALLOWED_VIDEO_THUMBNAIL_MIMES = new Set([
  'video/mp4',
  'video/webm',
  'video/quicktime',
  ...ALLOWED_THUMBNAIL_MIMES,
]);

const ALLOWED_VIDEO_MIMES = new Set([
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-m4v',
  'video/x-matroska',
  'video/ogg',
]);

// Resolve canonical MIME type matching file extension when client MIME is absent or generic.
function getCanonicalMimeType(filename: string, fileType?: string): string {
  const ext = filename.split('.').pop()?.toLowerCase() || '';
  const mimeMap: Record<string, string> = {
    mp4: 'video/mp4',
    mov: 'video/quicktime',
    webm: 'video/webm',
    m4v: 'video/x-m4v',
    mkv: 'video/x-matroska',
    ogv: 'video/ogg',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    gif: 'image/gif',
    avif: 'image/avif',
    heic: 'image/heic',
    heif: 'image/heif',
    tiff: 'image/tiff',
    bmp: 'image/bmp',
    jxl: 'image/jxl',
  };
  const resolved = mimeMap[ext];
  if (!resolved || !ALLOWED_UPLOAD_MIMES.has(resolved)) {
    throw new BizError('photo.invalidFileType');
  }

  const cleanType = fileType?.split(';')[0]?.trim().toLowerCase();
  if (cleanType && cleanType !== 'application/octet-stream' && ALLOWED_UPLOAD_MIMES.has(cleanType)) {
    const extIsVideo = ALLOWED_VIDEO_MIMES.has(resolved);
    const typeIsVideo = ALLOWED_VIDEO_MIMES.has(cleanType);
    if (extIsVideo === typeIsVideo) {
      return cleanType;
    }
  }

  return resolved;
}

const IMAGE_HEADER_MAGIC_SIGNATURES: { bytes: number[]; mask?: number[]; mime: string; check?: (buf: Buffer) => boolean }[] = [
  { bytes: [0xFF, 0xD8], mime: 'image/jpeg' },
  { bytes: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A], mime: 'image/png' },
  { bytes: [0x47, 0x49, 0x46, 0x38], mime: 'image/gif' },
  {
    bytes: [0x52, 0x49, 0x46, 0x46],
    mime: 'image/webp',
    check: (buf) => buf.length >= 12 && buf.toString('ascii', 8, 12) === 'WEBP',
  },
  { bytes: [0x49, 0x49, 0x2A, 0x00], mime: 'image/tiff' },
  { bytes: [0x4D, 0x4D, 0x00, 0x2A], mime: 'image/tiff' },
  { bytes: [0x42, 0x4D], mime: 'image/bmp' },
  { bytes: [0xFF, 0x0A], mime: 'image/jxl' },
  { bytes: [0x00, 0x00, 0x00, 0x0C, 0x4A, 0x58, 0x4C, 0x20], mime: 'image/jxl' },
];

const TEXT_POLYGLOT_PREFIXES = ['<html', '<!doctype', '<script', '<svg', '<?xml', '<?php', '#!'];

/**
 * Validate first 64+ header bytes of a directly uploaded object against expected MIME category.
 * Rejects HTML/SVG/script polyglots and mismatched executable/document headers stored via presigned URLs.
 */
export function verifyUploadedHeaderMagicBytes(headerBuf: Buffer, expectedMime: string): boolean {
  if (!headerBuf || headerBuf.length < 4) {
    return false;
  }

  const normalizedAscii = headerBuf.subarray(0, 64).toString('utf8').replace(/^\uFEFF/, '').trimStart().toLowerCase();
  if (normalizedAscii.startsWith('<') || TEXT_POLYGLOT_PREFIXES.some((prefix) => normalizedAscii.startsWith(prefix))) {
    return false;
  }

  const isExpectedVideo = ALLOWED_VIDEO_MIMES.has(expectedMime);

  // ISO Base Media File Format (`ftyp` box at offset 4) used by HEIC/HEIF/AVIF as well as MP4/MOV/M4V
  const hasFtypBox = headerBuf.length >= 12 && headerBuf.toString('ascii', 4, 8) === 'ftyp';
  if (isExpectedVideo) {
    const isEbml = headerBuf[0] === 0x1A && headerBuf[1] === 0x45 && headerBuf[2] === 0xDF && headerBuf[3] === 0xA3; // WebM/MKV
    const isOgg = headerBuf.toString('ascii', 0, 4) === 'OggS';
    return hasFtypBox || isEbml || isOgg;
  }

  if (hasFtypBox) {
    const brand = headerBuf.toString('ascii', 8, 12).toLowerCase();
    const imageBrands = new Set(['avif', 'avis', 'heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1']);
    return imageBrands.has(brand) || expectedMime === 'image/avif' || expectedMime === 'image/heic' || expectedMime === 'image/heif';
  }

  return IMAGE_HEADER_MAGIC_SIGNATURES.some((sig) => {
    if (headerBuf.length < sig.bytes.length) return false;
    const matched = sig.bytes.every((byte, idx) => headerBuf[idx] === byte);
    if (!matched) return false;
    return sig.check ? sig.check(headerBuf) : true;
  });
}

/**
 * Convert a storage object stream or typed body into a single Node.js Buffer.
 */
async function readStorageBodyToBuffer(body: unknown): Promise<Buffer> {
  if (Buffer.isBuffer(body)) {
    return body;
  }
  if (typeof (body as { transformToByteArray?: () => Promise<Uint8Array> }).transformToByteArray === 'function') {
    const bytes = await (body as { transformToByteArray: () => Promise<Uint8Array> }).transformToByteArray();
    return Buffer.from(bytes);
  }
  const chunks: Uint8Array[] = [];
  for await (const chunk of body as AsyncIterable<Uint8Array>) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const photoService = {

  // Query photos by page (publicly for guests or admin-scoped for logged-in administrators).
  async list(params: PhotoListBo, userId?: string): Promise<PageVo<PhotoVo>> {
    const isAdmin = await resolveIsAdminUser(userId);
    const status = params.status ?? PhotoStatusEnum.NORMAL;

    // Security: Strictly block unauthenticated guests and non-admin accounts from reading Trash/deleted photos
    if (!isAdmin && status !== PhotoStatusEnum.NORMAL) {
      return { list: [], total: 0 };
    }

    // Fast-path edge cache check for unauthenticated / non-admin public catalog queries
    const cacheKey = !isAdmin ? JSON.stringify(params) : null;
    if (cacheKey) {
      const cached = getFastPathCache(cacheKey);
      if (cached) return cached;
    }

    // Security: allowAllVisibility is strictly restricted to active administrators.
    const effectiveAllowAllVisibility = Boolean(isAdmin && params.allowAllVisibility);
    // Allow up to 10,000 for authenticated admin requests; clamp public/non-admin requests to 100
    const maxSize = isAdmin ? 10000 : 100;
    const size = Math.min(Math.max(1, params.size || PHOTO_LIST_PAGE_SIZE), maxSize);

    // Determine target sort column
    let orderColumn: any = photoTab.takenTime;
    if (params.sortBy === 'createTime') {
      orderColumn = photoTab.createTime;
    } else if (params.sortBy === 'size') {
      orderColumn = photoTab.size;
    } else if (params.sortBy === 'name') {
      orderColumn = photoTab.name;
    } else if (params.sortBy === 'type') {
      orderColumn = photoTab.type;
    } else if (status === PhotoStatusEnum.DELETE) {
      orderColumn = photoTab.recycleTime;
    }

    // Determine sort direction (asc / desc)
    const isAsc = params.sortOrder === 'asc';
    const sortFn = isAsc ? asc : desc;
    const compFn = isAsc ? gt : lt;

    // Media type rank expression:
    // asc = Videos First (video = 0, photo = 1)
    // desc = Photos First (photo = 0, video = 1)
    const isVideosFirst = params.sortOrder === 'asc';
    const isVideoSql = sql`(CASE WHEN ${photoTab.type} LIKE 'video/%' OR LOWER(${photoTab.name}) LIKE '%.mp4' OR LOWER(${photoTab.name}) LIKE '%.mov' OR LOWER(${photoTab.name}) LIKE '%.webm' THEN 1 ELSE 0 END)`;
    const typeRankSql = isVideosFirst
      ? sql<number>`(CASE WHEN ${isVideoSql} = 1 THEN 0 ELSE 1 END)`
      : sql<number>`(CASE WHEN ${isVideoSql} = 1 THEN 1 ELSE 0 END)`;

    // High-performance random sampling: replace PostgreSQL ORDER BY RANDOM() with in-memory Fisher-Yates cached IDs
    let shuffledTotalCount: number | undefined = undefined;
    if (params.shuffle && !params.sortBy && !params.cursorPhotoId && (!params.photoIds || params.photoIds.length === 0)) {
      const allShuffledIds = await this.randomIdList({
        status: params.status ?? null,
        albumId: params.albumId ?? null,
        startTakenTime: params.startTakenTime ?? null,
        endTakenTime: params.endTakenTime ?? null,
        visibility: params.visibility ?? null,
      }, userId);

      shuffledTotalCount = allShuffledIds.length;
      const offset = params.offset && params.offset > 0 ? params.offset : 0;
      const targetIds = allShuffledIds.slice(offset, offset + size);
      if (!targetIds.length) {
        return { list: [], total: allShuffledIds.length };
      }

      params.photoIds = targetIds;
    }

    const baseWhereList = [
      eq(photoTab.status, status)
    ];

    if (params.keyword?.trim()) {
      const sanitized = params.keyword.trim().slice(0, 100).replace(/[%_\\]/g, '\\$&');
      baseWhereList.push(ilike(photoTab.name, `%${sanitized}%`));
    }

    if (params.allowDownload !== undefined && params.allowDownload !== null) {
      baseWhereList.push(eq(photoTab.allowDownload, params.allowDownload ? 1 : 0));
    }

    if (params.startTakenTime) {
      baseWhereList.push(gte(photoTab.takenTime, params.startTakenTime));
    }

    if (params.endTakenTime) {
      baseWhereList.push(lte(photoTab.takenTime, params.endTakenTime));
    }

    // Media type filtering (all, photo, video)
    if (params.mediaType === 'video') {
      baseWhereList.push(sql`${isVideoSql} = 1`);
    } else if (params.mediaType === 'photo') {
      baseWhereList.push(sql`${isVideoSql} = 0`);
    }

    // Server-side GPS Location filtering (tagged, untagged, ignored)
    if (params.locationFilter === 'tagged') {
      baseWhereList.push(
        sql`EXISTS (
          SELECT 1 FROM ${exifTab}
          WHERE ${exifTab.photoId} = ${photoTab.photoId}
          AND ${exifTab.latitude} IS NOT NULL
          AND ${exifTab.longitude} IS NOT NULL
          AND ${exifTab.latitude} != 999
        )`
      );
    } else if (params.locationFilter === 'untagged') {
      baseWhereList.push(
        sql`NOT EXISTS (
          SELECT 1 FROM ${exifTab}
          WHERE ${exifTab.photoId} = ${photoTab.photoId}
          AND (
            (${exifTab.latitude} IS NOT NULL AND ${exifTab.longitude} IS NOT NULL AND ${exifTab.latitude} != 999)
            OR ${exifTab.latitude} = 999
          )
        )`
      );
    } else if (params.locationFilter === 'ignored') {
      baseWhereList.push(
        sql`EXISTS (
          SELECT 1 FROM ${exifTab}
          WHERE ${exifTab.photoId} = ${photoTab.photoId}
          AND ${exifTab.latitude} = 999
        )`
      );
    }

    // Scoped visibility filtering (Both, Gallery Only, Album Only, Archived):
    // Security: Guests and non-admin accounts cannot query ARCHIVED photos, orphan ALBUM_ONLY photos, or bypass visibility via photoIds.
    const requestedVisibility = params.visibility !== undefined && params.visibility !== null ? params.visibility : null;

    if (requestedVisibility !== null) {
      const isForbiddenVisibility =
        !isAdmin &&
        (requestedVisibility === PhotoVisibilityEnum.ARCHIVED ||
          (requestedVisibility === PhotoVisibilityEnum.ALBUM_ONLY && !params.albumId));
      if (isForbiddenVisibility) {
        return { list: [], total: 0 };
      }
      baseWhereList.push(eq(photoTab.visibility, requestedVisibility));
    } else if (status === PhotoStatusEnum.NORMAL && (!isAdmin || (!effectiveAllowAllVisibility && (!params.photoIds || params.photoIds.length === 0)))) {
      if (params.albumId) {
        baseWhereList.push(
          or(
            inArray(photoTab.visibility, [PhotoVisibilityEnum.BOTH, PhotoVisibilityEnum.ALBUM_ONLY]),
            isNull(photoTab.visibility)
          )!
        );
      } else {
        baseWhereList.push(
          or(
            inArray(photoTab.visibility, [PhotoVisibilityEnum.BOTH, PhotoVisibilityEnum.GALLERY_ONLY]),
            isNull(photoTab.visibility)
          )!
        );
      }
    }

    // Exclude photos belonging to archived albums when browsing general feeds or active albums
    const archivedIds = status === PhotoStatusEnum.NORMAL || params.albumId ? await getArchivedAlbumIds() : [];
    const isCurrentAlbumArchived = Boolean(params.albumId && archivedIds.includes(params.albumId));

    // Security: Unauthenticated guests and non-admin accounts are forbidden from viewing photos in archived albums
    if (isCurrentAlbumArchived && !isAdmin) {
      throw new BizError('auth.forbidden', 403);
    }

    if (!isCurrentAlbumArchived && status === PhotoStatusEnum.NORMAL) {
      if (archivedIds.length > 0) {
        baseWhereList.push(
          sql`NOT EXISTS (
            SELECT 1 FROM ${albumPhotoTab}
            WHERE ${albumPhotoTab.photoId} = ${photoTab.photoId}
            AND ${inArray(albumPhotoTab.albumId, archivedIds)}
          )`
        );
      }
    }

    const whereList = [...baseWhereList];

    // When specific photoIds are provided, skip cursor/time filters and use IN clause instead
    if (params.photoIds && params.photoIds.length > 0) {
      whereList.push(inArray(photoTab.photoId, params.photoIds));
    } else if (params.cursorPhotoId && params.cursorTime !== undefined && params.cursorTime !== null) {
      if (params.sortBy === 'type') {
        let cursorRank = 0;
        let cursorSubTime = '';
        if (params.cursorTime.includes('__')) {
          const parts = params.cursorTime.split('__');
          cursorRank = Number(parts[0]) || 0;
          cursorSubTime = parts[1] || '';
        } else {
          const isVideo = params.cursorTime.startsWith('video');
          cursorRank = isVideosFirst ? (isVideo ? 0 : 1) : (isVideo ? 1 : 0);
        }

        const timeCol = sql`COALESCE(${photoTab.takenTime}, '')`;
        const cursorWhere = sql`(
          ${typeRankSql} > ${cursorRank}
          OR (
            ${typeRankSql} = ${cursorRank}
            AND (
              ${timeCol} < ${cursorSubTime}
              OR (
                ${timeCol} = ${cursorSubTime}
                AND ${photoTab.photoId} < ${params.cursorPhotoId}
              )
            )
          )
        )`;
        whereList.push(cursorWhere);
      } else {
        const cursorVal = params.sortBy === 'size' ? Number(params.cursorTime) : params.cursorTime;
        const cursorWhere = or(
          compFn(orderColumn, cursorVal as any),
          and(
            eq(orderColumn, cursorVal as any),
            compFn(photoTab.photoId, params.cursorPhotoId)
          )
        );

        if (cursorWhere) {
          whereList.push(cursorWhere);
        }
      }
    }

    const offset = params.offset && params.offset > 0 ? params.offset : 0;

    // Parallel latency optimization: initiate count query concurrently with list query on first page
    const isSubsequentPage = Boolean(params.cursorPhotoId || (params.offset && params.offset > 0) || (params.photoIds?.length && shuffledTotalCount === undefined));
    const countQueryPromise = (!isSubsequentPage && shuffledTotalCount === undefined)
      ? (params.albumId
        ? readOrm
          .select({ total: count() })
          .from(photoTab)
          .innerJoin(albumPhotoTab, eq(photoTab.photoId, albumPhotoTab.photoId))
          .where(and(...baseWhereList, eq(albumPhotoTab.albumId, params.albumId)))
        : readOrm
          .select({ total: count() })
          .from(photoTab)
          .where(and(...baseWhereList)))
      : null;

    const listQueryPromise = params.albumId
      ? readOrm
        .select({
          ...getTableColumns(photoTab),
          isPinned: params.sortBy ? sql<number>`0` : albumPhotoTab.isPinned,
          pinnedAt: params.sortBy ? sql<string | null>`NULL` : albumPhotoTab.pinnedAt,
        })
        .from(photoTab)
        .innerJoin(albumPhotoTab, eq(photoTab.photoId, albumPhotoTab.photoId))
        .where(and(
          ...whereList,
          eq(albumPhotoTab.albumId, params.albumId)
        ))
        .orderBy(
          ...(params.sortBy
            ? []
            : [
              desc(albumPhotoTab.isPinned),
              desc(albumPhotoTab.pinnedAt),
            ]),
          ...(params.sortBy === 'type'
            ? [
              asc(typeRankSql),
              desc(sql`COALESCE(${photoTab.takenTime}, '')`),
              desc(photoTab.photoId),
            ]
            : [
              params.photoIds?.length
                ? asc(photoTab.photoId)
                : (params.shuffle && !params.sortBy && !params.cursorPhotoId ? sql`RANDOM()` : sortFn(orderColumn)),
              sortFn(photoTab.photoId),
            ])
        )
        .offset(offset)
        .limit(size)
      : readOrm
        .select()
        .from(photoTab)
        .where(and(...whereList))
        .orderBy(
          ...(params.sortBy === 'type'
            ? [
              asc(typeRankSql),
              desc(sql`COALESCE(${photoTab.takenTime}, '')`),
              desc(photoTab.photoId),
            ]
            : [
              params.photoIds?.length
                ? asc(photoTab.photoId)
                : (params.shuffle && !params.sortBy && !params.cursorPhotoId ? sql`RANDOM()` : sortFn(orderColumn)),
              sortFn(photoTab.photoId),
            ])
        )
        .offset(offset)
        .limit(size);

    const [list, countResult] = await Promise.all([
      listQueryPromise,
      countQueryPromise ? countQueryPromise.catch(() => [{ total: 0 }]) : Promise.resolve(null),
    ]);

    if (!list.length) {
      return {
        list: [],
        total: 0,
      };
    }

    const photoIds = list.map((photo: any) => photo.photoId);
    const [fileStorageList, exifMap, fileMap, albumMap] = await Promise.all([
      storageService.getStorageList(),
      exifService.listByPhotoIds(photoIds, true),
      fileService.listByPhotoIds(photoIds),
      albumService.listAlbumMapByPhotoIds(photoIds),
    ]);

    const result = list.map((photo: any) => {
      const fileStorage = fileStorageList.find((item: any) => item.storageId === photo.storageId);
      const domain = formatHttpUrl(fileStorage?.domain);

      return this.toPhotoVo(
        photo,
        fileMap.get(photo.photoId) ?? [],
        fileStorage,
        domain,
        exifMap.get(photo.photoId) ?? null,
        userId,
        albumMap.get(photo.photoId) ?? [],
        Boolean(photo.isPinned === 1),
        true // isGridList: lightweight EXIF payload
      );
    });

    // In-memory stable order preservation matching requested photoIds sequence
    if (params.photoIds && params.photoIds.length > 0) {
      const idOrder = new Map(params.photoIds.map((id, i) => [id, i]));
      result.sort((a, b) => (idOrder.get(a.photoId) ?? 0) - (idOrder.get(b.photoId) ?? 0));
    }

    let totalCount: number | undefined = shuffledTotalCount;
    if (countResult && countResult[0]) {
      totalCount = Number(countResult[0].total ?? 0);
    }

    const output: PageVo<PhotoVo> = {
      list: result,
      ...(totalCount !== undefined ? { total: totalCount } : {})
    };


    if (cacheKey) {
      setFastPathCache(cacheKey, output, 60);
    }

    return output;
  },

  // Return all photo IDs in random order for client-side random pagination.
  async randomIdList(params: PhotoRandomIdListBo, userId?: string): Promise<string[]> {
    const isAdmin = await resolveIsAdminUser(userId);
    const status = params.status ?? PhotoStatusEnum.NORMAL;

    // Security: Block unauthenticated guests and non-admins from querying deleted/Trash photo IDs
    if (!isAdmin && status !== PhotoStatusEnum.NORMAL) {
      return [];
    }

    const whereList = [
      eq(photoTab.status, status)
    ];

    if (params.startTakenTime) {
      whereList.push(gte(photoTab.takenTime, params.startTakenTime));
    }

    if (params.endTakenTime) {
      whereList.push(lte(photoTab.takenTime, params.endTakenTime));
    }

    const requestedVisibility = params.visibility !== undefined && params.visibility !== null ? params.visibility : null;

    if (requestedVisibility !== null) {
      if (
        !isAdmin &&
        (requestedVisibility === PhotoVisibilityEnum.ARCHIVED ||
          (requestedVisibility === PhotoVisibilityEnum.ALBUM_ONLY && !params.albumId))
      ) {
        return [];
      }
      whereList.push(eq(photoTab.visibility, requestedVisibility));
    } else if (status === PhotoStatusEnum.NORMAL) {
      if (params.albumId) {
        whereList.push(
          or(
            inArray(photoTab.visibility, [PhotoVisibilityEnum.BOTH, PhotoVisibilityEnum.ALBUM_ONLY]),
            isNull(photoTab.visibility)
          )!
        );
      } else {
        whereList.push(
          or(
            inArray(photoTab.visibility, [PhotoVisibilityEnum.BOTH, PhotoVisibilityEnum.GALLERY_ONLY]),
            isNull(photoTab.visibility)
          )!
        );
      }
    }

    // Exclude photos belonging to archived albums when browsing general feeds or active albums
    const archivedIds = status === PhotoStatusEnum.NORMAL || params.albumId ? await getArchivedAlbumIds() : [];
    const isCurrentAlbumArchived = Boolean(params.albumId && archivedIds.includes(params.albumId));

    // Security: Unauthenticated guests and non-admins cannot request random IDs for archived albums
    if (isCurrentAlbumArchived && !isAdmin) {
      return [];
    }

    if (!isCurrentAlbumArchived && status === PhotoStatusEnum.NORMAL) {
      if (archivedIds.length > 0) {
        whereList.push(
          sql`NOT EXISTS (
            SELECT 1 FROM ${albumPhotoTab}
            WHERE ${albumPhotoTab.photoId} = ${photoTab.photoId}
            AND ${inArray(albumPhotoTab.albumId, archivedIds)}
          )`
        );
      }
    }

    if (params.excludeVideos) {
      whereList.push(sql`COALESCE(${photoTab.type}, '') NOT LIKE 'video/%'`);
    }

    // In-memory Fisher-Yates shuffle replaces database ORDER BY RANDOM(), eliminating heavy table scans and sort overhead in PostgreSQL
    const cacheKey = JSON.stringify({ ...params, isAdmin });
    const cached = randomIdBaseCache.get(cacheKey);
    if (cached && Date.now() < cached.expires) {
      return [...cached.pinnedIds, ...shuffleArray(cached.unpinnedIds)];
    }

    const rows = params.albumId
      ? await readOrm
        .select({
          photoId: photoTab.photoId,
          isPinned: albumPhotoTab.isPinned,
          pinnedAt: albumPhotoTab.pinnedAt,
        })
        .from(photoTab)
        .innerJoin(albumPhotoTab, eq(photoTab.photoId, albumPhotoTab.photoId))
        .where(and(...whereList, eq(albumPhotoTab.albumId, params.albumId)))
        .orderBy(
          desc(albumPhotoTab.isPinned),
          desc(albumPhotoTab.pinnedAt),
          desc(photoTab.photoId)
        )
        .limit(5000)
      : await readOrm
        .select({ photoId: photoTab.photoId })
        .from(photoTab)
        .where(and(...whereList))
        .orderBy(desc(photoTab.photoId))
        .limit(5000);

    const pinnedIds: string[] = [];
    const unpinnedIds: string[] = [];

    for (const row of rows as any[]) {
      if (row.isPinned === 1) {
        pinnedIds.push(row.photoId);
      } else {
        unpinnedIds.push(row.photoId);
      }
    }

    // Keep bounded in-memory cache (max 100 entries)
    if (randomIdBaseCache.size > 100) {
      const oldest = randomIdBaseCache.keys().next().value;
      if (oldest) randomIdBaseCache.delete(oldest);
    }
    randomIdBaseCache.set(cacheKey, {
      pinnedIds,
      unpinnedIds,
      expires: Date.now() + 30 * 1000,
    });

    return [...pinnedIds, ...shuffleArray(unpinnedIds)];
  },

  // Statistics by day of photos that have shooting time (publicly for guests or user-specific for logged-in admin).
  async takenDateList(params: PhotoTakenDateListBo, userId?: string): Promise<PhotoTakenDateVo[]> {
    const cacheKey = !userId ? JSON.stringify(params) : null;
    if (cacheKey) {
      const entry = takenDateCache.get(cacheKey);
      if (entry && Date.now() < entry.expires) {
        return entry.data;
      }
    }

    const whereList = [
      eq(photoTab.status, PhotoStatusEnum.NORMAL),
      isNotNull(photoTab.takenTime),
    ];

    if (params.albumId) {
      whereList.push(
        or(
          inArray(photoTab.visibility, [PhotoVisibilityEnum.BOTH, PhotoVisibilityEnum.ALBUM_ONLY]),
          isNull(photoTab.visibility)
        )!
      );
    } else {
      whereList.push(
        or(
          inArray(photoTab.visibility, [PhotoVisibilityEnum.BOTH, PhotoVisibilityEnum.GALLERY_ONLY]),
          isNull(photoTab.visibility)
        )!
      );
    }

    // Exclude photos belonging to archived albums when browsing general feeds or active albums
    const archivedIds = await getArchivedAlbumIds();
    const isCurrentAlbumArchived = params.albumId ? archivedIds.includes(params.albumId) : false;

    // Security: Unauthenticated guests cannot query shooting dates for archived albums
    if (isCurrentAlbumArchived && !userId) {
      return [];
    }

    if (!isCurrentAlbumArchived && archivedIds.length > 0) {
      whereList.push(
        sql`NOT EXISTS (
          SELECT 1 FROM ${albumPhotoTab}
          WHERE ${albumPhotoTab.photoId} = ${photoTab.photoId}
          AND ${inArray(albumPhotoTab.albumId, archivedIds)}
        )`
      );
    }

    // Group by calendar day (YYYY-MM-DD) from takenTime ISO timestamp string.
    const takenDate = sql<string>`substr(${photoTab.takenTime}, 1, 10)`;
    const selectColumns = {
      date: takenDate,
      count: count(photoTab.photoId),
    };

    const list = params.albumId
      ? await readOrm
        .select(selectColumns)
        .from(photoTab)
        .innerJoin(albumPhotoTab, eq(photoTab.photoId, albumPhotoTab.photoId))
        .where(and(
          ...whereList,
          eq(albumPhotoTab.albumId, params.albumId)
        ))
        .groupBy(takenDate)
        .orderBy(asc(takenDate))
      : await readOrm
        .select(selectColumns)
        .from(photoTab)
        .where(and(...whereList))
        .groupBy(takenDate)
        .orderBy(asc(takenDate));

    const result = list.map((item: any) => ({
      date: item.date,
      count: Number(item.count),
    }));

    if (cacheKey) {
      if (takenDateCache.size > 50) {
        const oldest = takenDateCache.keys().next().value;
        if (oldest) takenDateCache.delete(oldest);
      }
      takenDateCache.set(cacheKey, {
        data: result,
        expires: Date.now() + 60 * 1000,
      });
    }

    return result;
  },

  // Query photos taken on this day (month & day) in previous years.
  async onThisDay(params: PhotoOnThisDayBo = {}, userId?: string): Promise<PhotoOnThisDayVo> {
    const now = new Date();
    // If tzOffset (minutes) is provided, clamp [-840, 840] and calculate client's local date
    if (typeof params.tzOffset === 'number' && !isNaN(params.tzOffset)) {
      const clampedOffset = Math.max(-840, Math.min(840, Math.floor(params.tzOffset)));
      const utcMs = now.getTime() + (now.getTimezoneOffset() * 60000);
      const clientDate = new Date(utcMs + (clampedOffset * 60000));
      now.setTime(clientDate.getTime());
    }

    const currentYear = typeof params.year === 'number' && !isNaN(params.year)
      ? Math.max(1900, Math.min(2100, Math.floor(params.year)))
      : now.getFullYear();
    const currentMonth = typeof params.month === 'number' && !isNaN(params.month)
      ? Math.max(1, Math.min(12, Math.floor(params.month)))
      : (now.getMonth() + 1);
    const currentDay = typeof params.day === 'number' && !isNaN(params.day)
      ? Math.max(1, Math.min(31, Math.floor(params.day)))
      : now.getDate();

    const monthStr = String(currentMonth).padStart(2, '0');
    const dayStr = String(currentDay).padStart(2, '0');
    const targetMonthDay = `${monthStr}-${dayStr}`;
    const currentYearStr = String(currentYear);

    // Fast-path in-memory cache check for public visitors (5-minute TTL)
    const cacheKey = !userId ? `${targetMonthDay}_${currentYear}` : null;
    if (cacheKey) {
      const entry = onThisDayCache.get(cacheKey);
      if (entry && Date.now() < entry.expires) {
        return entry.data;
      }
    }

    try {
      // If admin disabled On This Day feature in settings, return clean empty list immediately
      const setting = await settingService.get();
      if (setting.onThisDay === SettingOnThisDayEnum.DISABLE) {
        return {
          date: targetMonthDay,
          total: 0,
          list: [],
        };
      }

      const baseWhereList = [
        eq(photoTab.status, PhotoStatusEnum.NORMAL),
        isNotNull(photoTab.takenTime),
        sql`length(${photoTab.takenTime}) >= 10`,
        sql`substr(${photoTab.takenTime}, 6, 5) = ${targetMonthDay}`,
        sql`substr(${photoTab.takenTime}, 1, 4) < ${currentYearStr}`,
        or(
          inArray(photoTab.visibility, [PhotoVisibilityEnum.BOTH, PhotoVisibilityEnum.GALLERY_ONLY]),
          isNull(photoTab.visibility)
        )!,
      ];

      const archivedIds = await getArchivedAlbumIds();
      if (archivedIds.length > 0) {
        baseWhereList.push(
          sql`NOT EXISTS (
            SELECT 1 FROM ${albumPhotoTab}
            WHERE ${albumPhotoTab.photoId} = ${photoTab.photoId}
            AND ${inArray(albumPhotoTab.albumId, archivedIds)}
          )`
        );
      }

      const list = await readOrm
        .select()
        .from(photoTab)
        .where(and(...baseWhereList))
        .orderBy(
          desc(sql`substr(${photoTab.takenTime}, 1, 4)`),
          desc(photoTab.takenTime),
          desc(photoTab.photoId)
        )
        .limit(30);

      if (!list.length) {
        const emptyOutput = {
          date: targetMonthDay,
          total: 0,
          list: [],
        };
        if (cacheKey) {
          onThisDayCache.set(cacheKey, {
            data: emptyOutput,
            expires: Date.now() + 5 * 60 * 1000,
          });
        }
        return emptyOutput;
      }

      const photoIds = list.map((photo: Photo) => photo.photoId);
      const [fileStorageList, exifMap, fileMap, albumMap] = await Promise.all([
        storageService.getStorageList(),
        exifService.listByPhotoIds(photoIds, true),
        fileService.listByPhotoIds(photoIds),
        albumService.listAlbumMapByPhotoIds(photoIds),
      ]);

      const result: PhotoOnThisDayItemVo[] = list.map((photo: Photo) => {
        const fileStorage = fileStorageList.find((item: Storage) => item.storageId === photo.storageId);
        const domain = formatHttpUrl(fileStorage?.domain);

        const vo = this.toPhotoVo(
          photo,
          fileMap.get(photo.photoId) ?? [],
          fileStorage,
          domain,
          exifMap.get(photo.photoId) ?? null,
          userId,
          albumMap.get(photo.photoId) ?? [],
          false,
          true // isGridList: lightweight EXIF payload
        );

        const photoYear = parseInt((photo.takenTime || '').substring(0, 4), 10);
        const yearsAgo = isNaN(photoYear) ? 1 : Math.max(1, currentYear - photoYear);

        return {
          ...vo,
          year: isNaN(photoYear) ? currentYear - 1 : photoYear,
          yearsAgo,
        };
      });

      const output: PhotoOnThisDayVo = {
        date: targetMonthDay,
        total: result.length,
        list: result,
      };

      if (cacheKey) {
        if (onThisDayCache.size > 20) {
          const oldest = onThisDayCache.keys().next().value;
          if (oldest) onThisDayCache.delete(oldest);
        }
        onThisDayCache.set(cacheKey, {
          data: output,
          expires: Date.now() + 5 * 60 * 1000,
        });
      }

      return output;
    } catch (err) {
      console.warn('[photoService.onThisDay] Graceful fallback on database error:', err);
      return {
        date: targetMonthDay,
        total: 0,
        list: [],
      };
    }
  },

  // Generate storage based on original file name key, ensuring filename is sanitized against path traversal.
  async resolvePhotoKey(userId: string, name: string) {

    const safeName = sanitizeFileName(name.trim());

    if (!safeName) {
      throw new BizError('photo.fileNameRequired');
    }

    let key = buildPhotoKey(userId, safeName);
    const [existing] = await readOrm
      .select({ fileId: fileTab.fileId })
      .from(fileTab)
      .where(eq(fileTab.key, key))
      .limit(1);

    if (existing) {
      const { baseName, extName } = splitFileName(safeName);
      key = buildPhotoKey(userId, `${baseName}_${formatFileTimestamp()}${extName}`);
    }

    return key;
  },

  // Generate presigned PUT URL for direct-to-storage upload (S3 / Cloudflare R2).
  async getPresignedUploadUrl(params: { filename: string; fileType: string; storageId?: string }, userId?: string): Promise<{ uploadUrl: string; key: string; storageId: string }> {
    if (!userId) {
      throw new BizError('auth.failed', 401);
    }

    const filename = params.filename?.trim();
    if (!filename) {
      throw new BizError('photo.fileNameRequired');
    }

    const fileType = getCanonicalMimeType(filename, params.fileType);
    if (!ALLOWED_UPLOAD_MIMES.has(fileType)) {
      throw new BizError('photo.invalidFileType');
    }

    let storageList = await storageService.getStorageList();
    let targetStorage: Storage | undefined = params.storageId
      ? storageList.find((s) => s.storageId === params.storageId)
      : storageList[0];

    // If requested storageId is not found in cache, force refresh from database
    if (!targetStorage && params.storageId) {
      storageList = await storageService.getStorageList(true);
      targetStorage = storageList.find((s) => s.storageId === params.storageId);
      if (!targetStorage) {
        targetStorage = (await storageService.getStorageById(params.storageId)) || undefined;
      }
      if (!targetStorage) {
        throw new BizError('storage.notFound');
      }
    }

    if (!targetStorage && !params.storageId) {
      targetStorage = storageList[0];
    }

    if (!targetStorage) {
      throw new BizError('storage.notFound');
    }

    const key = await this.resolvePhotoKey(userId, filename);
    const uploadUrl = await storage.getPresignedPutUrl(key, fileType, targetStorage.storageId);

    return {
      uploadUrl,
      key,
      storageId: targetStorage.storageId,
    };
  },

  // Generate presigned PUT URLs for direct-to-storage photo upload (original, preview, and thumbnail).
  async getPresignedPhotoUploadUrls(
    params: PhotoPresignedPhotoUploadUrlsBo,
    userId?: string
  ): Promise<PhotoPresignedPhotoUploadUrlsVo> {
    if (!userId) {
      throw new BizError('auth.failed', 401);
    }

    const filename = params.filename?.trim();
    if (!filename) {
      throw new BizError('photo.fileNameRequired');
    }

    const checksum = params.checksum?.trim();
    if (!checksum) {
      throw new BizError('photo.checksumRequired');
    }

    const fileType = getCanonicalMimeType(filename, params.fileType);
    if (!ALLOWED_UPLOAD_MIMES.has(fileType)) {
      throw new BizError('photo.invalidFileType');
    }

    const ALLOWED_THUMBNAIL_MIMES = new Set(['image/avif', 'image/webp', 'image/jpeg', 'image/png']);
    const thumbnailType = params.thumbnailType || 'image/avif';
    if (!ALLOWED_THUMBNAIL_MIMES.has(thumbnailType)) {
      throw new BizError('photo.invalidFileType');
    }

    // Checksum must be a valid cryptographic hex digest (e.g. SHA-1 40-char, SHA-256 64-char, or MD5 32-char)
    if (!/^[a-fA-F0-9]{32,64}$/.test(checksum)) {
      throw new BizError('photo.checksumInvalid');
    }

    let storageList = await storageService.getStorageList();
    let targetStorage: Storage | undefined = params.storageId
      ? storageList.find((s) => s.storageId === params.storageId)
      : storageList[0];

    // If requested storageId is not found in cache, force refresh from database
    if (!targetStorage && params.storageId) {
      storageList = await storageService.getStorageList(true);
      targetStorage = storageList.find((s) => s.storageId === params.storageId);
      if (!targetStorage) {
        targetStorage = (await storageService.getStorageById(params.storageId)) || undefined;
      }
      if (!targetStorage) {
        throw new BizError('storage.notFound');
      }
    }

    if (!targetStorage && !params.storageId) {
      targetStorage = storageList[0];
    }

    if (!targetStorage) {
      throw new BizError('storage.notFound');
    }

    const photoId = createId();
    const originalKey = await this.resolvePhotoKey(userId, filename);
    const previewKey = buildPreviewKey(checksum, photoId);

    const thumbnailExt = thumbnailType.includes('avif') ? '.avif' : thumbnailType.includes('jpeg') ? '.jpg' : '.webp';
    const thumbnailKey = buildThumbnailKey(checksum, photoId, thumbnailExt);

    const originalSize = typeof params.size === 'number' && params.size > 0 ? params.size : undefined;
    const [originalUploadUrl, previewUploadUrl, thumbnailUploadUrl] = await Promise.all([
      storage.getPresignedPutUrl(originalKey, fileType, targetStorage.storageId, originalSize),
      storage.getPresignedPutUrl(previewKey, 'image/jpeg', targetStorage.storageId),
      storage.getPresignedPutUrl(thumbnailKey, thumbnailType, targetStorage.storageId),
    ]);

    return {
      photoId,
      storageId: targetStorage.storageId,
      originalKey,
      originalUploadUrl,
      previewKey,
      previewUploadUrl,
      thumbnailKey,
      thumbnailUploadUrl,
    };
  },

  // Initiate S3 / Cloudflare R2 direct multipart upload session for large video files.
  async initiateMultipartUpload(params: PhotoMultipartInitiateBo, userId?: string): Promise<PhotoMultipartInitiateVo> {
    if (!userId) {
      throw new BizError('auth.failed', 401);
    }

    const filename = params.filename?.trim();
    if (!filename) {
      throw new BizError('photo.fileNameRequired');
    }

    const fileType = getCanonicalMimeType(filename, params.fileType);
    if (!ALLOWED_VIDEO_MIMES.has(fileType)) {
      throw new BizError('photo.invalidFileType');
    }
    let storageList = await storageService.getStorageList();
    let targetStorage: Storage | undefined = params.storageId
      ? storageList.find((s) => s.storageId === params.storageId)
      : storageList[0];

    if (!targetStorage && params.storageId) {
      storageList = await storageService.getStorageList(true);
      targetStorage = storageList.find((s) => s.storageId === params.storageId);
      if (!targetStorage) {
        targetStorage = (await storageService.getStorageById(params.storageId)) || undefined;
      }
      if (!targetStorage) {
        throw new BizError('storage.notFound');
      }
    }

    if (!targetStorage && !params.storageId) {
      targetStorage = storageList[0];
    }

    if (!targetStorage) {
      throw new BizError('storage.notFound');
    }

    const key = await this.resolvePhotoKey(userId, filename);
    const uploadId = await storage.createMultipartUpload(key, fileType, targetStorage.storageId);

    return {
      uploadId,
      key,
      storageId: targetStorage.storageId,
    };
  },

  // Generate presigned PUT URL for a specific part chunk in a multipart upload.
  async getMultipartPartUrl(params: PhotoMultipartPartUrlBo, userId?: string): Promise<PhotoMultipartPartUrlVo> {
    if (!userId) {
      throw new BizError('auth.failed', 401);
    }

    const key = params.key?.trim();
    const uploadId = params.uploadId?.trim();
    const partNumber = Number(params.partNumber);

    // Security: Validate key prefix matches user namespace and prevent path traversal
    if (!key || !uploadId || !key.startsWith(`originals/${userId}/`) || key.includes('..')) {
      throw new BizError('param.invalid');
    }

    // Security: Validate partNumber integer within S3/R2 range [1, 10000]
    if (!partNumber || !Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) {
      throw new BizError('param.invalid');
    }

    const uploadUrl = await storage.getPresignedPartUrl(key, uploadId, partNumber, params.storageId);

    return {
      uploadUrl,
    };
  },

  // Complete an S3 / Cloudflare R2 multipart upload session by assembling all parts.
  async completeMultipartUpload(params: PhotoMultipartCompleteBo, userId?: string): Promise<PhotoMultipartCompleteVo> {
    if (!userId) {
      throw new BizError('auth.failed', 401);
    }

    const key = params.key?.trim();
    const uploadId = params.uploadId?.trim();

    // Security: Validate key prefix matches user namespace and prevent path traversal
    if (!key || !uploadId || !key.startsWith(`originals/${userId}/`) || key.includes('..')) {
      throw new BizError('param.invalid');
    }

    if (!Array.isArray(params.parts) || params.parts.length === 0 || params.parts.length > 10000) {
      throw new BizError('param.invalid');
    }

    // Security: Validate multipart part integrity (PartNumber must be 1..10000, ETag alphanumeric/quotes/hyphen)
    for (const part of params.parts) {
      const partNum = Number(part?.PartNumber);
      const etag = typeof part?.ETag === 'string' ? part.ETag.trim() : '';
      if (!partNum || !Number.isInteger(partNum) || partNum < 1 || partNum > 10000 || !/^[a-zA-Z0-9"-]{1,128}$/.test(etag)) {
        throw new BizError('param.invalid');
      }
    }

    await storage.completeMultipartUpload(key, uploadId, params.parts, params.storageId);

    // Security: Verify assembled object size and leading magic bytes to block multipart polyglots
    try {
      const expectedMime = getCanonicalMimeType(key);
      const headCheck = await storage.head(key, params.storageId);
      if (!headCheck.exists || (headCheck.size && headCheck.size > 2 * 1024 * 1024 * 1024)) {
        await storage.delete(key, params.storageId).catch(() => {});
        throw new BizError(headCheck.size && headCheck.size > 2 * 1024 * 1024 * 1024 ? 'photo.fileTooLarge' : 'photo.uploadFailed', 400);
      }
      const headerObj = await storage.get(key, params.storageId, 'bytes=0-63');
      const headerBuf = (await readStorageBodyToBuffer(headerObj.body)).subarray(0, 64);
      if (!verifyUploadedHeaderMagicBytes(headerBuf, expectedMime)) {
        await storage.delete(key, params.storageId).catch(() => {});
        throw new BizError('photo.invalidFileType', 400);
      }
    } catch (verifyErr) {
      if (verifyErr instanceof BizError) throw verifyErr;
      throw new BizError('photo.uploadFailed', 400);
    }

    return {
      success: true,
      key,
    };
  },

  // Abort an S3 / Cloudflare R2 multipart upload session and discard uploaded parts.
  async abortMultipartUpload(params: PhotoMultipartAbortBo, userId?: string): Promise<{ success: boolean }> {
    if (!userId) {
      throw new BizError('auth.failed', 401);
    }

    const key = params.key?.trim();
    const uploadId = params.uploadId?.trim();

    // Security: Validate key prefix matches user namespace and prevent path traversal
    if (!key || !uploadId || !key.startsWith(`originals/${userId}/`) || key.includes('..')) {
      throw new BizError('param.invalid');
    }

    await storage.abortMultipartUpload(key, uploadId, params.storageId);

    return {
      success: true,
    };
  },

  // Helper to normalize copy suffixes (e.g. "IMG_1234 (1)" -> "IMG_1234", "photo - Copy" -> "photo").
  stripCopySuffix(filename: string): string {
    const base = filename.replace(/\.[^/.]+$/, '');
    return base
      .replace(/\s*\((?:copy|\d+)\)$/i, '')
      .replace(/[\s_-]+(?:copy|salinan)$/i, '')
      .trim()
      .toLowerCase();
  },

  // High-precision multi-tier deduplication check: uses cryptographic SHA-1 checksum, visual signature (ThumbHash), or exact copy metadata.
  async exists(params: PhotoExistsBo, userId?: string): Promise<PhotoExistsVo> {
    const checksum = params.checksum?.trim();
    const name = params.name?.trim();
    const size = params.size;
    const width = params.width;
    const height = params.height;
    const incomingThumbHash = params.thumbHash?.trim();

    if (!checksum && !name && !incomingThumbHash) {
      return { duplicate: false };
    }

    const setting = await settingService.get();

    if (setting.photoDedup !== SettingPhotoDedupEnum.ENABLE) {
      return { duplicate: false };
    }

    const baseConditions = [
      eq(photoTab.status, PhotoStatusEnum.NORMAL),
    ];
    if (userId) {
      baseConditions.push(eq(photoTab.userId, userId));
    }

    // Helper to return duplicate result with existing photo VO
    const returnDuplicate = async (dupId: string): Promise<PhotoExistsVo> => {
      const existingPhoto = await this.getById(dupId, userId);
      return { duplicate: true, photoId: dupId, photo: existingPhoto };
    };

    // 1. Exact Binary Checksum Match (100% Guaranteed Exact File)
    if (checksum) {
      const [duplicatePhoto] = await readOrm
        .select({ photoId: photoTab.photoId })
        .from(photoTab)
        .where(and(...baseConditions, eq(photoTab.checksum, checksum)))
        .limit(1);

      if (duplicatePhoto) {
        return returnDuplicate(duplicatePhoto.photoId);
      }
    }

    // 2. Perceptual Visual Similarity Match (via ThumbHash, tolerant to re-compression, format change, or slight noise)
    if (incomingThumbHash && incomingThumbHash.length >= 10) {
      const incomingSig = createVisualSignature('incoming', incomingThumbHash);
      if (incomingSig) {
        const candidates = await readOrm
          .select({
            photoId: photoTab.photoId,
            thumbHash: photoTab.thumbHash,
            width: photoTab.width,
            height: photoTab.height,
          })
          .from(photoTab)
          .where(and(...baseConditions, isNotNull(photoTab.thumbHash)))
          .limit(1000);

        for (const cand of candidates) {
          if (!cand.thumbHash) continue;
          if (cand.thumbHash === incomingThumbHash) {
            return returnDuplicate(cand.photoId);
          }
          const candSig = createVisualSignature(cand.photoId, cand.thumbHash);
          if (candSig) {
            const similarity = calculateVisualSimilarity(incomingSig, candSig);
            if (similarity >= 0.965) {
              return returnDuplicate(cand.photoId);
            }
          }
        }
      }
    }

    // 3. Exact Duplicate Copy Match (Same base filename copy AND matching dimensions)
    if (name && width && height) {
      const baseClean = this.stripCopySuffix(name);
      if (baseClean.length >= 3) {
        const candidates = await readOrm
          .select({
            photoId: photoTab.photoId,
            name: photoTab.name,
            size: photoTab.size,
            width: photoTab.width,
            height: photoTab.height
          })
          .from(photoTab)
          .where(
            and(
              ...baseConditions,
              eq(photoTab.width, width),
              eq(photoTab.height, height)
            )
          )
          .limit(30);

        const matched = candidates.find((c) => {
          if (!c.name) return false;
          if (this.stripCopySuffix(c.name) === baseClean) return true;
          if (size && c.size === size) return true;
          return false;
        });

        if (matched) {
          return returnDuplicate(matched.photoId);
        }
      }
    }

    // 4. Exact Resolution & File Size Match (different name, but identical dimensions & byte size)
    if (size && width && height) {
      const [exactSizeMatch] = await readOrm
        .select({ photoId: photoTab.photoId })
        .from(photoTab)
        .where(
          and(
            ...baseConditions,
            eq(photoTab.width, width),
            eq(photoTab.height, height),
            eq(photoTab.size, size)
          )
        )
        .limit(1);

      if (exactSizeMatch) {
        return returnDuplicate(exactSizeMatch.photoId);
      }
    }

    return { duplicate: false };
  },

  // Upload a single photo, Backend generation preview, thumbnail and meta information.
  async add(form: FormData, userId: string): Promise<PhotoAddResultVo> {

    const file = form.get('file') as File;
    const storageId = String(form.get('storageId') ?? '');
    const albumId = String(form.get('albumId') ?? '');
    const lastModified = Number(form.get('lastModified') ?? 0);
    const allowDownloadRaw = form.get('allowDownload');
    const allowDownload = allowDownloadRaw === 'true' || allowDownloadRaw === '1';

    if (!file) {
      throw new BizError('photo.selectRequired');
    }

    let fileStorageList = await storageService.getStorageList();
    const activeStorage = fileStorageList.find((item: any) => item.status === StorageStatusEnum.NORMAL);
    const targetStorageId = storageId || activeStorage?.storageId;

    if (!targetStorageId && fileStorageList.length === 0) {
      throw new BizError('storage.configRequired');
    }

    let fileStorage = fileStorageList.find((item: any) => item.storageId === targetStorageId);

    // If targetStorageId not found in cache, force refresh from database
    if (!fileStorage && targetStorageId) {
      fileStorageList = await storageService.getStorageList(true);
      fileStorage = fileStorageList.find((item: any) => item.storageId === targetStorageId);
      if (!fileStorage) {
        fileStorage = (await storageService.getStorageById(targetStorageId)) || undefined;
      }
      if (!fileStorage && storageId) {
        throw new BizError('storage.notFound');
      }
    }

    if (!fileStorage && !storageId) {
      fileStorage = fileStorageList[0];
    }

    if (!fileStorage) {
      throw new BizError('storage.notFound');
    }

    // Assign final targetStorageId
    const activeStorageId = fileStorage.storageId;

    const { buffer, name, type } = await this.readPhotoUpload(file);
    const checksum = await fileChecksum(new Blob([new Uint8Array(buffer)]));
    const images = await processPhotoImages(buffer, type);

    const finalBuffer = images.optimizedOriginalBuffer;
    const finalSize = images.optimizedOriginalSize;
    const finalType = images.optimizedOriginalType;

    // Multi-Tiered Smart Deduplication Check (Checksum, Visual ThumbHash, Resolution & Size, Normalized Filename)
    const existingCheck = await this.exists({
      checksum,
      name,
      size: finalSize,
      width: images.width,
      height: images.height,
      thumbHash: images.thumbHash,
    }, userId);

    if (existingCheck.duplicate && existingCheck.photoId) {
      if (albumId) {
        await albumService.addPhoto({ albumIds: [albumId], photoIds: [existingCheck.photoId] }, userId);
      }
      const existingPhotoVo = await this.getById(existingCheck.photoId, userId);
      return { photo: existingPhotoVo, duplicate: true };
    }

    const meta = await readPhotoExifFromBuffer(buffer);

    // Merge client-provided GPS & EXIF (extracted directly from uncompressed original file in browser)
    const clientLatRaw = form.get('latitude');
    const clientLngRaw = form.get('longitude');
    const clientAltRaw = form.get('altitude');
    const clientTakenTime = form.get('takenTime');
    const clientExifJson = form.get('exifJson');

    const parseCoord = (raw: unknown, min: number, max: number): number | null => {
      if (raw === null || raw === undefined || raw === '') return null;
      const n = typeof raw === 'number' ? raw : Number(raw);
      return Number.isFinite(n) && n >= min && n <= max ? n : null;
    };

    const clientLat = parseCoord(clientLatRaw, -90, 90);
    const clientLng = parseCoord(clientLngRaw, -180, 180);
    const clientAlt = parseCoord(clientAltRaw, -10000, 100000);

    const serverLat = parseCoord(meta.latitude, -90, 90);
    const serverLng = parseCoord(meta.longitude, -180, 180);
    const serverAlt = parseCoord(meta.altitude, -10000, 100000);

    const finalLatitude = serverLat ?? clientLat;
    const finalLongitude = serverLng ?? clientLng;
    const finalAltitude = serverAlt ?? clientAlt;
    const finalTakenTime = meta.takenTime ?? (typeof clientTakenTime === 'string' && clientTakenTime ? clientTakenTime : null) ?? new Date(lastModified > 0 ? lastModified : Date.now()).toISOString();

    let finalExif = meta.exif;
    if (!finalExif && typeof clientExifJson === 'string' && clientExifJson) {
      if (clientExifJson.length <= 65536) {
        try {
          const parsed = JSON.parse(clientExifJson);
          if (parsed && typeof parsed === 'object') {
            finalExif = JSON.stringify(parsed);
          }
        } catch {
          finalExif = null;
        }
      }
    }

    const takenTime = finalTakenTime;
    const key = await this.resolvePhotoKey(userId, name);
    const photoId = createId();
    const preview = buildPreviewKey(checksum, photoId);
    const thumbnailExt = images.thumbnailType?.includes('avif') ? '.avif' : '.webp';
    const thumbnail = buildThumbnailKey(checksum, photoId, thumbnailExt);

    const originalMetadata = [
      ['Cache-Control', 'private, max-age=604800'],
      ['Content-Disposition', buildContentDisposition(name)]
    ];
    const derivativeCacheMetadata = [['Cache-Control', 'public, max-age=31536000, immutable']];

    await storage.put([
      {
        key,
        body: finalBuffer,
        type: finalType,
        metadata: originalMetadata,
      },
      {
        key: preview,
        body: images.previewBuffer,
        type: 'image/jpeg',
        metadata: derivativeCacheMetadata,
      },
      {
        key: thumbnail,
        body: images.thumbnailBuffer,
        type: images.thumbnailType || 'image/avif',
        metadata: derivativeCacheMetadata,
      },
    ], activeStorageId);

    const now = new Date().toISOString();

    const [photo] = await orm.insert(photoTab).values({
      photoId,
      name,
      thumbHash: images.thumbHash,
      checksum,
      type: finalType,
      typeDesc: finalType.split('/').pop() || finalType,
      size: finalSize,
      width: images.width,
      height: images.height,
      takenTime,
      createTime: now,
      userId,
      status: PhotoStatusEnum.NORMAL,
      storageId: activeStorageId,
      allowDownload: allowDownload ? 1 : 0
    }).returning();

    const files = await fileService.save([
      { fileId: createId(), photoId, key, type: FileTypeEnum.ORIGINAL, fileType: finalType, size: finalSize },
      { fileId: createId(), photoId, key: preview, type: FileTypeEnum.PREVIEW, fileType: 'image/jpeg', size: images.previewBuffer.length },
      { fileId: createId(), photoId, key: thumbnail, type: FileTypeEnum.THUMBNAIL, fileType: images.thumbnailType || 'image/avif', size: images.thumbnailBuffer.length },
    ]);

    await exifService.save(photoId, {
      exif: finalExif,
      latitude: finalLatitude,
      longitude: finalLongitude,
      altitude: finalAltitude,
    });

    if (albumId) {
      await albumService.addPhoto({
        albumIds: [albumId],
        photoIds: [photo.photoId]
      }, userId);
    }

    const domain = formatHttpUrl(fileStorage.domain);

    void syncService.bump('photo', 1);

    return {
      photo: this.toPhotoVo(photo, files, fileStorage, domain, {
        photoId,
        exif: finalExif,
        latitude: finalLatitude,
        longitude: finalLongitude,
        altitude: finalAltitude,
      }),
      duplicate: false,
    };
  },

  // Register a video file that was directly uploaded to R2 via presigned URL, generate derivative poster/thumbnail, and save metadata.
  async addVideo(params: PhotoAddVideoBo, userId: string): Promise<PhotoAddResultVo> {
    if (!userId) {
      throw new BizError('auth.failed', 401);
    }
    const {
      key,
      storageId,
      name,
      size,
      type,
      width,
      height,
      duration = 0,
      checksum,
      thumbHash = '',
      albumId,
      lastModified = 0,
      allowDownload = false,
      latitude,
      longitude,
      altitude,
      takenTime,
      exifJson,
      posterBase64,
    } = params;

    // Security: Validate key prefix matches user namespace and prevent path traversal
    if (!key || !key.startsWith(`originals/${userId}/`) || key.includes('..')) {
      throw new BizError('param.invalid');
    }

    const cleanVideoThumbKey = params.videoThumbnailKey?.trim();
    if (
      cleanVideoThumbKey &&
      (
        (!cleanVideoThumbKey.startsWith('thumbnails/') && !cleanVideoThumbKey.startsWith('previews/')) ||
        cleanVideoThumbKey.includes('..') ||
        cleanVideoThumbKey.includes('\0') ||
        cleanVideoThumbKey.includes('\\')
      )
    ) {
      throw new BizError('photo.invalidStorageKey', 400);
    }

    // Security: Enforce positive, valid file size limit (max 2GB for direct video upload)
    if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) {
      throw new BizError('param.invalid');
    }
    if (size > 2 * 1024 * 1024 * 1024) {
      throw new BizError('photo.fileTooLarge');
    }

    const sanitizedName = sanitizeFileName(name?.trim() || 'video.mp4');

    // Security: Enforce approved video MIME type allowlist
    const cleanType = type?.split(';')[0]?.trim().toLowerCase();
    const finalType = cleanType && ALLOWED_VIDEO_MIMES.has(cleanType)
      ? cleanType
      : getCanonicalMimeType(sanitizedName, type);
    if (!ALLOWED_VIDEO_MIMES.has(finalType)) {
      throw new BizError('photo.invalidFileType');
    }

    let fileStorageList = await storageService.getStorageList();
    let videoStorage: Storage | undefined = storageId
      ? fileStorageList.find((s) => s.storageId === storageId)
      : fileStorageList[0];

    // If requested storageId not found in cache, force refresh from database
    if (!videoStorage && storageId) {
      fileStorageList = await storageService.getStorageList(true);
      videoStorage = fileStorageList.find((s) => s.storageId === storageId);
      if (!videoStorage) {
        videoStorage = (await storageService.getStorageById(storageId)) || undefined;
      }
      if (!videoStorage) {
        throw new BizError('storage.notFound');
      }
    }

    if (!videoStorage && !storageId) {
      videoStorage = fileStorageList[0];
    }

    if (!videoStorage) {
      throw new BizError('storage.notFound');
    }

    if (videoStorage.status === StorageStatusEnum.DISABLE) {
      throw new BizError('storage.disabled');
    }

    // Security: Verify video object exists in storage and validate binary container magic bytes
    try {
      const headCheck = await storage.head(key, videoStorage.storageId);
      if (!headCheck.exists) {
        throw new BizError('photo.uploadFailed', 400);
      }
      if (headCheck.size && headCheck.size > 2 * 1024 * 1024 * 1024) {
        throw new BizError('photo.fileTooLarge');
      }
      const headMime = headCheck.contentType?.split(';')[0]?.trim().toLowerCase();
      if (headMime && headMime !== 'application/octet-stream' && !ALLOWED_VIDEO_MIMES.has(headMime)) {
        throw new BizError('photo.invalidFileType', 400);
      }
      const headerObj = await storage.get(key, videoStorage.storageId, 'bytes=0-63');
      const headerBuf = (await readStorageBodyToBuffer(headerObj.body)).subarray(0, 64);
      if (!verifyUploadedHeaderMagicBytes(headerBuf, finalType)) {
        throw new BizError('photo.invalidFileType', 400);
      }
    } catch (headErr) {
      if (headErr instanceof BizError) throw headErr;
      console.warn('[STORAGE] Head check warning during addVideo:', headErr);
      throw new BizError('photo.uploadFailed', 400);
    }

    // Process poster frame buffer if provided by client (JPEG/WebP)
    let previewKey = '';
    let thumbnailKey = '';
    let finalThumbHash = thumbHash;
    let posterWidth = 0;
    let posterHeight = 0;
    const photoId = createId();

    if (posterBase64) {
      try {
        const base64Data = posterBase64.replace(/^data:image\/\w+;base64,/, '');
        const posterBuffer = Buffer.from(base64Data, 'base64');
        const images = await processPhotoImages(posterBuffer, 'image/jpeg');
        posterWidth = images.width;
        posterHeight = images.height;
        finalThumbHash = images.thumbHash || thumbHash;
        previewKey = buildPreviewKey(checksum, photoId);
        thumbnailKey = buildThumbnailKey(checksum, photoId);

        const derivativeCacheMetadata = [['Cache-Control', 'public, max-age=31536000, immutable']];
        await storage.put([
          {
            key: previewKey,
            body: images.previewBuffer,
            type: 'image/jpeg',
            metadata: derivativeCacheMetadata,
          },
          {
            key: thumbnailKey,
            body: images.thumbnailBuffer,
            type: 'image/webp',
            metadata: derivativeCacheMetadata,
          },
        ], videoStorage.storageId);
      } catch (err) {
        console.error('Failed to process video poster thumbnail:', err);
      }
    }

    // Deduplication check: verify video does not already exist in gallery
    const existingCheck = await this.exists({
      checksum,
      name: sanitizedName,
      size,
      width: width || posterWidth,
      height: height || posterHeight,
      thumbHash: finalThumbHash,
      duration,
    }, userId);

    if (existingCheck.duplicate && existingCheck.photoId) {
      if (albumId) {
        await albumService.addPhoto({ albumIds: [albumId], photoIds: [existingCheck.photoId] }, userId);
      }
      const existingPhotoVo = await this.getById(existingCheck.photoId, userId);
      return { photo: existingPhotoVo, duplicate: true };
    }

    const now = new Date().toISOString();
    const finalTakenTime = takenTime || (lastModified > 0 ? new Date(lastModified).toISOString() : now);
    const typeDesc = finalType.split('/').pop()?.toUpperCase() || 'MP4';

    const [photo] = await orm.insert(photoTab).values({
      photoId,
      name: sanitizedName,
      thumbHash: finalThumbHash,
      checksum,
      type: finalType,
      typeDesc,
      size,
      width: width || posterWidth || 1280,
      height: height || posterHeight || 720,
      takenTime: finalTakenTime,
      createTime: now,
      userId,
      status: PhotoStatusEnum.NORMAL,
      storageId: videoStorage.storageId,
      allowDownload: allowDownload ? 1 : 0,
    }).returning();

    const fileRecords: { fileId: string; photoId: string; key: string; type: number; fileType: string; size: number }[] = [
      { fileId: createId(), photoId, key, type: FileTypeEnum.ORIGINAL, fileType: finalType, size },
    ];
    if (previewKey) {
      fileRecords.push({ fileId: createId(), photoId, key: previewKey, type: FileTypeEnum.PREVIEW, fileType: 'image/jpeg', size: 50000 });
    }
    if (thumbnailKey) {
      fileRecords.push({ fileId: createId(), photoId, key: thumbnailKey, type: FileTypeEnum.THUMBNAIL, fileType: 'image/webp', size: 25000 });
    }
    if (cleanVideoThumbKey) {
      const thumbHead = await storage.head(cleanVideoThumbKey, videoStorage.storageId);
      if (!thumbHead) {
        throw new BizError('photo.notFound', 404);
      }
      const actualThumbType = (thumbHead.contentType || '').split(';')[0]?.trim().toLowerCase();
      if (actualThumbType && !ALLOWED_VIDEO_THUMBNAIL_MIMES.has(actualThumbType)) {
        throw new BizError('photo.invalidFileType', 400);
      }
      fileRecords.push({
        fileId: createId(),
        photoId,
        key: cleanVideoThumbKey,
        type: FileTypeEnum.THUMBNAIL_VIDEO,
        fileType: actualThumbType || 'video/mp4',
        size: thumbHead.size || params.videoThumbnailSize || 350000,
      });
    }

    const files = await fileService.save(fileRecords);

    // Build rich video EXIF metadata JSON (combining video specs with camera details if present)
    const videoMeta: Record<string, unknown> = {
      FileType: typeDesc,
      Duration: duration > 0 ? `${Math.floor(duration / 60)}:${String(Math.round(duration % 60)).padStart(2, '0')}` : undefined,
      ImageWidth: width,
      ImageHeight: height,
      VideoCodec: 'H.264 / AVC1',
    };
    let finalExif: string;
    if (exifJson && typeof exifJson === 'string' && exifJson.length <= 65536) {
      try {
        const parsed = JSON.parse(exifJson);
        finalExif = JSON.stringify({ ...videoMeta, ...(parsed && typeof parsed === 'object' ? parsed : {}) });
      } catch {
        finalExif = JSON.stringify(videoMeta);
      }
    } else {
      finalExif = JSON.stringify(videoMeta);
    }

    const parseCoord = (raw: unknown, min: number, max: number): number | null => {
      if (raw === null || raw === undefined || raw === '') return null;
      const n = typeof raw === 'number' ? raw : Number(raw);
      return Number.isFinite(n) && n >= min && n <= max ? n : null;
    };
    const finalVideoLat = parseCoord(latitude, -90, 90);
    const finalVideoLng = parseCoord(longitude, -180, 180);
    const finalVideoAlt = parseCoord(altitude, -10000, 100000);

    await exifService.save(photoId, {
      exif: finalExif,
      latitude: finalVideoLat,
      longitude: finalVideoLng,
      altitude: finalVideoAlt,
    });

    if (albumId) {
      await albumService.addPhoto({
        albumIds: [albumId],
        photoIds: [photo.photoId],
      }, userId);
    }

    const domain = formatHttpUrl(videoStorage.domain);

    void syncService.bump('photo', 1);

    return {
      photo: this.toPhotoVo(photo, files, videoStorage, domain, {
        photoId,
        exif: finalExif,
        latitude: finalVideoLat,
        longitude: finalVideoLng,
        altitude: finalVideoAlt,
      }),
      duplicate: false,
    };
  },

  // Register a photo directly uploaded to Cloudflare R2 / S3 via presigned URLs with derivatives and metadata.
  async addDirect(params: PhotoAddDirectBo, userId: string): Promise<PhotoAddResultVo> {
    if (!userId) {
      throw new BizError('auth.failed', 401);
    }
    const {
      photoId,
      key,
      previewKey,
      thumbnailKey,
      previewSize = 100000,
      thumbnailSize = 30000,
      storageId,
      name,
      size,
      type,
      width,
      height,
      checksum,
      thumbHash = '',
      albumId,
      lastModified = 0,
      allowDownload = false,
      latitude,
      longitude,
      altitude,
      takenTime,
      exifJson,
    } = params;

    // Security: Validate storage key format, prevent path traversal, and ensure key belongs to current user
    const userOriginalPrefix = `originals/${userId}/`;
    const legacyUserPrefix = `${userId}/`;
    if (
      !key ||
      key.includes('..') ||
      key.includes('\0') ||
      (!key.startsWith(userOriginalPrefix) && !key.startsWith(legacyUserPrefix))
    ) {
      throw new BizError('photo.invalidStorageKey', 400);
    }

    if (
      !previewKey ||
      previewKey.includes('..') ||
      previewKey.includes('\0') ||
      !previewKey.startsWith('previews/')
    ) {
      throw new BizError('photo.invalidStorageKey', 400);
    }

    if (
      !thumbnailKey ||
      thumbnailKey.includes('..') ||
      thumbnailKey.includes('\0') ||
      !thumbnailKey.startsWith('thumbnails/')
    ) {
      throw new BizError('photo.invalidStorageKey', 400);
    }

    const cleanThumbType = params.thumbnailType?.split(';')[0]?.trim().toLowerCase();
    if (cleanThumbType && !ALLOWED_THUMBNAIL_MIMES.has(cleanThumbType)) {
      throw new BizError('photo.invalidFileType', 400);
    }

    // Security: Enforce strictly positive file size within limit (max 500MB)
    if (!size || typeof size !== 'number' || size <= 0 || size > 500 * 1024 * 1024) {
      throw new BizError('photo.fileTooLarge');
    }

    const safePreviewSize = typeof previewSize === 'number' && previewSize > 0 ? previewSize : 100000;
    const safeThumbnailSize = typeof thumbnailSize === 'number' && thumbnailSize > 0 ? thumbnailSize : 30000;

    const sanitizedName = sanitizeFileName(name?.trim() || 'photo.jpg');

    const cleanType = type?.split(';')[0]?.trim().toLowerCase();
    const finalType = getCanonicalMimeType(sanitizedName, cleanType);
    if (!ALLOWED_UPLOAD_MIMES.has(finalType)) {
      throw new BizError('photo.invalidFileType');
    }

    let fileStorageList = await storageService.getStorageList();
    let photoStorage: Storage | undefined = storageId
      ? fileStorageList.find((s) => s.storageId === storageId)
      : fileStorageList[0];

    if (!photoStorage && storageId) {
      fileStorageList = await storageService.getStorageList(true);
      photoStorage = fileStorageList.find((s) => s.storageId === storageId);
      if (!photoStorage) {
        photoStorage = (await storageService.getStorageById(storageId)) || undefined;
      }
      if (!photoStorage) {
        throw new BizError('storage.notFound');
      }
    }

    if (!photoStorage && !storageId) {
      photoStorage = fileStorageList[0];
    }

    if (!photoStorage) {
      throw new BizError('storage.notFound');
    }

    if (photoStorage.status === StorageStatusEnum.DISABLE) {
      throw new BizError('storage.disabled');
    }

    // Security: Verify object exists in storage to prevent phantom entries
    try {
      const headCheck = await storage.head(key, photoStorage.storageId);
      if (!headCheck.exists) {
        throw new BizError('photo.uploadFailed', 400);
      }
      if (headCheck.size && headCheck.size > 500 * 1024 * 1024) {
        throw new BizError('photo.fileTooLarge');
      }
      const headMime = headCheck.contentType?.split(';')[0]?.trim().toLowerCase();
      if (headMime && headMime !== 'application/octet-stream' && !ALLOWED_UPLOAD_MIMES.has(headMime)) {
        throw new BizError('photo.invalidFileType', 400);
      }
      // Security: Inspect leading magic bytes of direct-to-R2 original to block HTML/SVG/script polyglots
      const headerObj = await storage.get(key, photoStorage.storageId, 'bytes=0-63');
      const headerBuf = (await readStorageBodyToBuffer(headerObj.body)).subarray(0, 64);
      if (!verifyUploadedHeaderMagicBytes(headerBuf, finalType)) {
        throw new BizError('photo.invalidFileType', 400);
      }
      if (previewKey) {
        const previewHead = await storage.head(previewKey, photoStorage.storageId).catch(() => ({ exists: true }));
        if (!previewHead.exists) {
          throw new BizError('photo.uploadFailed', 400);
        }
      }
      if (thumbnailKey) {
        const thumbHead = await storage.head(thumbnailKey, photoStorage.storageId).catch(() => ({ exists: true }));
        if (!thumbHead.exists) {
          throw new BizError('photo.uploadFailed', 400);
        }
      }
    } catch (headErr) {
      if (headErr instanceof BizError) throw headErr;
      console.warn('[STORAGE] Head check warning during addDirect:', headErr);
      throw new BizError('photo.uploadFailed', 400);
    }

    // Deduplication check: verify photo does not already exist in gallery
    const existingCheck = await this.exists({
      checksum,
      name: sanitizedName,
      size,
      width,
      height,
      thumbHash,
    }, userId);

    if (existingCheck.duplicate && existingCheck.photoId) {
      if (albumId) {
        await albumService.addPhoto({ albumIds: [albumId], photoIds: [existingCheck.photoId] }, userId);
      }
      const existingPhotoVo = await this.getById(existingCheck.photoId, userId);
      return { photo: existingPhotoVo, duplicate: true };
    }

    const now = new Date().toISOString();
    const finalTakenTime = takenTime || (lastModified > 0 ? new Date(lastModified).toISOString() : now);
    const typeDesc = finalType.split('/').pop()?.toUpperCase() || 'JPEG';

    // Validate client-provided photoId or generate a fresh secure ID
    let finalPhotoId = createId();
    if (photoId && typeof photoId === 'string' && /^[a-zA-Z0-9_\-]{8,64}$/.test(photoId.trim())) {
      const cleanPhotoId = photoId.trim();
      const [existing] = await readOrm
        .select({ id: photoTab.photoId })
        .from(photoTab)
        .where(eq(photoTab.photoId, cleanPhotoId))
        .limit(1);

      if (!existing) {
        finalPhotoId = cleanPhotoId;
      }
    }

    const [photo] = await orm.insert(photoTab).values({
      photoId: finalPhotoId,
      name: sanitizedName,
      thumbHash,
      checksum,
      type: finalType,
      typeDesc,
      size,
      width: width || 1920,
      height: height || 1080,
      takenTime: finalTakenTime,
      createTime: now,
      userId,
      status: PhotoStatusEnum.NORMAL,
      storageId: photoStorage.storageId,
      allowDownload: allowDownload ? 1 : 0,
    }).returning();

    const finalThumbType = cleanThumbType || (thumbnailKey.endsWith('.avif') ? 'image/avif' : thumbnailKey.endsWith('.jpg') ? 'image/jpeg' : 'image/webp');
    const fileRecords: { fileId: string; photoId: string; key: string; type: number; fileType: string; size: number }[] = [
      { fileId: createId(), photoId: finalPhotoId, key, type: FileTypeEnum.ORIGINAL, fileType: finalType, size },
      { fileId: createId(), photoId: finalPhotoId, key: previewKey, type: FileTypeEnum.PREVIEW, fileType: 'image/jpeg', size: safePreviewSize },
      { fileId: createId(), photoId: finalPhotoId, key: thumbnailKey, type: FileTypeEnum.THUMBNAIL, fileType: finalThumbType, size: safeThumbnailSize },
    ];

    const files = await fileService.save(fileRecords);

    const parseCoord = (raw: unknown, min: number, max: number): number | null => {
      if (raw === null || raw === undefined || raw === '') return null;
      const n = typeof raw === 'number' ? raw : Number(raw);
      return Number.isFinite(n) && n >= min && n <= max ? n : null;
    };
    const finalLat = parseCoord(latitude, -90, 90);
    const finalLng = parseCoord(longitude, -180, 180);
    const finalAlt = parseCoord(altitude, -10000, 100000);

    let finalExif: string | null = null;
    if (typeof exifJson === 'string' && exifJson.trim() && exifJson.length <= 65536) {
      try {
        const parsed = JSON.parse(exifJson);
        if (parsed && typeof parsed === 'object') {
          finalExif = JSON.stringify(parsed);
        }
      } catch {
        finalExif = null;
      }
    }

    await exifService.save(finalPhotoId, {
      exif: finalExif,
      latitude: finalLat,
      longitude: finalLng,
      altitude: finalAlt,
    });

    if (albumId) {
      await albumService.addPhoto({
        albumIds: [albumId],
        photoIds: [photo.photoId],
      }, userId);
    }

    const domain = formatHttpUrl(photoStorage.domain);

    void syncService.bump('photo', 1);

    return {
      photo: this.toPhotoVo(photo, files, photoStorage, domain, {
        photoId: finalPhotoId,
        exif: exifJson || null,
        latitude: finalLat,
        longitude: finalLng,
        altitude: finalAlt,
      }),
      duplicate: false,
    };
  },

  // Move the specified photos of the current user to the trash, And record the recycling time.
  async recycle(params: PhotoRecycleBo, userId?: string): Promise<void> {
    if (!params.photoIds?.length) {
      throw new BizError('photo.selectRequired');
    }
    if (params.photoIds.length > 500) {
      throw new BizError('photo.batchLimitExceeded');
    }

    const CHUNK_SIZE = 100;
    const validPhotoIds: string[] = [];
    for (let i = 0; i < params.photoIds.length; i += CHUNK_SIZE) {
      const chunk = params.photoIds.slice(i, i + CHUNK_SIZE);
      const whereList = [inArray(photoTab.photoId, chunk)];
      if (userId) {
        whereList.push(eq(photoTab.userId, userId));
      }

      const targetPhotos = await orm
        .select({ photoId: photoTab.photoId })
        .from(photoTab)
        .where(and(...whereList));
      validPhotoIds.push(...targetPhotos.map((p) => p.photoId));
    }

    if (!validPhotoIds.length) {
      return;
    }

    const nowIso = new Date().toISOString();
    for (let i = 0; i < validPhotoIds.length; i += CHUNK_SIZE) {
      const chunk = validPhotoIds.slice(i, i + CHUNK_SIZE);
      await orm.update(photoTab)
        .set({
          status: PhotoStatusEnum.DELETE,
          recycleTime: nowIso
        })
        .where(inArray(photoTab.photoId, chunk));

      // Automatically unpin recycled photos from any albums so they do not hold pin slots
      await orm.update(albumPhotoTab)
        .set({ isPinned: 0, pinnedAt: null })
        .where(inArray(albumPhotoTab.photoId, chunk));
    }

    invalidatePhotoFastPathCache();
    void syncService.bump('photo', -validPhotoIds.length);
  },

  // Move all photos of the specified user to the trash, And record the recycling time.
  async recycleByUserId(userId: string): Promise<void> {
    const whereList = [];
    if (userId) {
      whereList.push(eq(photoTab.userId, userId));
    }

    await orm.update(photoTab)
      .set({
        status: PhotoStatusEnum.DELETE,
        recycleTime: new Date(0).toISOString()
      })
      .where(whereList.length ? and(...whereList) : undefined);

    // Automatically unpin user's recycled photos from all albums
    const userPhotos = await orm
      .select({ photoId: photoTab.photoId })
      .from(photoTab)
      .where(eq(photoTab.userId, userId));

    const userPhotoIds = userPhotos.map((p) => p.photoId);
    if (userPhotoIds.length > 0) {
      const CHUNK_SIZE = 100;
      for (let i = 0; i < userPhotoIds.length; i += CHUNK_SIZE) {
        const chunk = userPhotoIds.slice(i, i + CHUNK_SIZE);
        await orm.update(albumPhotoTab)
          .set({ isPinned: 0, pinnedAt: null })
          .where(inArray(albumPhotoTab.photoId, chunk));
      }
    }

    invalidatePhotoFastPathCache();
    void syncService.bump('photo');
  },

  // Set the display scope / visibility of specified photos (Both, Gallery Only, Album Only, Archived).
  async setVisibility(params: PhotoSetVisibilityBo, userId?: string): Promise<void> {
    if (!params.photoIds?.length) {
      throw new BizError('photo.selectRequired');
    }
    if (params.photoIds.length > 500) {
      throw new BizError('photo.batchLimitExceeded');
    }

    if (!params.visibility) {
      throw new BizError('photo.visibilityRequired');
    }

    const CHUNK_SIZE = 100;
    const validPhotoIds: string[] = [];
    for (let i = 0; i < params.photoIds.length; i += CHUNK_SIZE) {
      const chunk = params.photoIds.slice(i, i + CHUNK_SIZE);
      const whereList = [inArray(photoTab.photoId, chunk)];
      if (userId) {
        whereList.push(eq(photoTab.userId, userId));
      }

      const targetPhotos = await orm
        .select({ photoId: photoTab.photoId })
        .from(photoTab)
        .where(and(...whereList));
      validPhotoIds.push(...targetPhotos.map((p) => p.photoId));
    }

    if (!validPhotoIds.length) {
      return;
    }

    for (let i = 0; i < validPhotoIds.length; i += CHUNK_SIZE) {
      const chunk = validPhotoIds.slice(i, i + CHUNK_SIZE);
      await orm.update(photoTab)
        .set({
          visibility: params.visibility
        })
        .where(inArray(photoTab.photoId, chunk));

      // If visibility is hidden from albums (ARCHIVED or GALLERY_ONLY), unpin them from albums and reset cover references
      if (params.visibility === PhotoVisibilityEnum.ARCHIVED || params.visibility === PhotoVisibilityEnum.GALLERY_ONLY) {
        await orm.update(albumPhotoTab)
          .set({ isPinned: 0, pinnedAt: null })
          .where(inArray(albumPhotoTab.photoId, chunk));

        await orm.update(albumTab)
          .set({ coverPhotoId: null, isManualCover: 0, updateTime: new Date().toISOString() })
          .where(inArray(albumTab.coverPhotoId, chunk));
      }
    }

    invalidatePhotoFastPathCache();
    void syncService.bump('all');
  },

  // Restore the specified photos in the current user's recycle bin.
  async restore(params: PhotoRestoreBo, userId?: string): Promise<void> {
    if (!params.photoIds?.length) {
      throw new BizError('photo.selectRequired');
    }
    if (params.photoIds.length > 500) {
      throw new BizError('photo.batchLimitExceeded');
    }

    const CHUNK_SIZE = 100;
    const validPhotoIds: string[] = [];
    for (let i = 0; i < params.photoIds.length; i += CHUNK_SIZE) {
      const chunk = params.photoIds.slice(i, i + CHUNK_SIZE);
      const whereList = [inArray(photoTab.photoId, chunk)];
      if (userId) {
        whereList.push(eq(photoTab.userId, userId));
      }

      const targetPhotos = await orm
        .select({ photoId: photoTab.photoId })
        .from(photoTab)
        .where(and(...whereList));
      validPhotoIds.push(...targetPhotos.map((p) => p.photoId));
    }

    if (!validPhotoIds.length) {
      return;
    }

    for (let i = 0; i < validPhotoIds.length; i += CHUNK_SIZE) {
      const chunk = validPhotoIds.slice(i, i + CHUNK_SIZE);
      await orm.update(photoTab)
        .set({
          status: PhotoStatusEnum.NORMAL,
          recycleTime: null
        })
        .where(inArray(photoTab.photoId, chunk));
    }

    invalidatePhotoFastPathCache();
    void syncService.bump('photo', validPhotoIds.length);
  },

  // Completely delete the specified photo files and database records of the current user.
  async delete(params: PhotoDeleteBo, userId?: string): Promise<void> {
    if (!params.photoIds?.length) {
      throw new BizError('photo.selectRequired');
    }
    if (params.photoIds.length > 500) {
      throw new BizError('photo.batchLimitExceeded');
    }

    const fileStorageList = await storageService.list();

    const CHUNK_SIZE = 100;
    const photos: any[] = [];
    for (let i = 0; i < params.photoIds.length; i += CHUNK_SIZE) {
      const chunk = params.photoIds.slice(i, i + CHUNK_SIZE);
      const selectWhere = [inArray(photoTab.photoId, chunk)];
      if (userId) {
        selectWhere.push(eq(photoTab.userId, userId));
      }

      const chunkPhotos = await orm
        .select()
        .from(photoTab)
        .where(and(...selectWhere));
      photos.push(...chunkPhotos);
    }
    const photoIds = photos.map((photo: any) => photo.photoId);

    if (!photoIds.length) {
      return;
    }

    const fileMap = await fileService.listByPhotoIds(photoIds);

    for (const fileStorage of fileStorageList.list as any[]) {
      const keys = photos
        .filter((photo: any) => photo.storageId === fileStorage.storageId)
        .flatMap((photo: any) => (fileMap.get(photo.photoId) ?? []).map((item: any) => item.key));

      await storage.delete(keys, fileStorage.storageId);
    }

    for (let i = 0; i < photoIds.length; i += CHUNK_SIZE) {
      const chunk = photoIds.slice(i, i + CHUNK_SIZE);
      await orm.delete(albumPhotoTab)
        .where(inArray(albumPhotoTab.photoId, chunk));

      // Security: Reset dangling cover photo references in albumTab for permanently deleted photos
      await orm.update(albumTab)
        .set({ coverPhotoId: null, isManualCover: 0, updateTime: new Date().toISOString() })
        .where(inArray(albumTab.coverPhotoId, chunk));
    }

    await fileService.deleteByPhotoIds(photoIds);
    await commentService.deleteByPhotoIds(photoIds);
    await exifService.deleteByPhotoIds(photoIds);
    await reactionService.deleteByPhotoIds(photoIds);
    await insightsService.deleteByPhotoIds(photoIds);
    await analyticsService.deleteByPhotoIds(photoIds);

    for (let i = 0; i < photoIds.length; i += CHUNK_SIZE) {
      const chunk = photoIds.slice(i, i + CHUNK_SIZE);
      await orm.delete(photoTab)
        .where(inArray(photoTab.photoId, chunk));
    }

    invalidatePhotoFastPathCache();
    void syncService.bump('all');
  },

  // Clean the photo files and database records in the current user's Recycle Bin.
  async clear(userId: string): Promise<void> {

    const setting = await settingService.get();
    const syncDelete = setting.syncDelete === SettingSyncDeleteEnum.ENABLE;
    const now = new Date().toISOString();

    await this.clearDeletedPhotos({
      userId,
      recycleTime: now,
      syncDelete
    });

    void syncService.bump('all');
  },

  // Regularly clean up photo files and database records in the Recycle Bin that exceed the set retention days.
  async clearExpired(): Promise<void> {

    const setting = await settingService.get();

    const syncDelete = setting.syncDelete === SettingSyncDeleteEnum.ENABLE;
    const expireTime = new Date(Date.now() - setting.clearLast * 24 * 60 * 60 * 1000).toISOString();

    await this.clearDeletedPhotos({
      recycleTime: expireTime,
      syncDelete
    });
  },

  // Cycle through the recycle bin photo files and database records by the passed in value.
  async clearDeletedPhotos(params: { userId?: string, recycleTime: string, syncDelete: boolean }): Promise<void> {
    const fileStorageList = params.syncDelete ? await storageService.list() : null;
    const MAX_BATCHES = 50; // Cap to 50 batches (max 5,000 photos per run) to prevent serverless function timeout
    let batchCount = 0;

    while (batchCount < MAX_BATCHES) {
      batchCount++;
      const whereList = [
        lte(photoTab.recycleTime, params.recycleTime),
        eq(photoTab.status, PhotoStatusEnum.DELETE)
      ];

      if (params.userId) {
        whereList.push(eq(photoTab.userId, params.userId));
      }

      // Only take each time 100 strip, Avoid clearing too many photos at once resulting in large storage deletion requests.
      const photos = await orm
        .select()
        .from(photoTab)
        .where(and(...whereList))
        .limit(100);

      if (!photos.length) {
        return;
      }

      const photoIds = photos.map((photo: any) => photo.photoId);
      const fileMap = await fileService.listByPhotoIds(photoIds);

      if (fileStorageList) {
        for (const fileStorage of fileStorageList.list as any[]) {

          const keys = photos
            .filter((photo: any) => photo.storageId === fileStorage.storageId)
            .flatMap((photo: any) => (fileMap.get(photo.photoId) ?? []).map((item: any) => item.key));
          await storage.delete(keys, fileStorage.storageId);

        }
      }

      await orm.delete(albumPhotoTab)
        .where(inArray(albumPhotoTab.photoId, photoIds));

      // Security: Reset dangling cover photo references in albumTab for permanently deleted photos
      await orm.update(albumTab)
        .set({ coverPhotoId: null, isManualCover: 0, updateTime: new Date().toISOString() })
        .where(inArray(albumTab.coverPhotoId, photoIds));

      await fileService.deleteByPhotoIds(photoIds);
      await commentService.deleteByPhotoIds(photoIds);
      await exifService.deleteByPhotoIds(photoIds);
      await reactionService.deleteByPhotoIds(photoIds);
      await insightsService.deleteByPhotoIds(photoIds);
      await analyticsService.deleteByPhotoIds(photoIds);

      await orm.delete(photoTab)
        .where(and(
          ...whereList,
          inArray(photoTab.photoId, photoIds)
        ));
    }
  },

  // Query single photo by ID.
  async getById(photoId: string, currentUserId?: string): Promise<PhotoVo | null> {
    const [photo] = await readOrm
      .select()
      .from(photoTab)
      .where(eq(photoTab.photoId, photoId))
      .limit(1);

    if (!photo) {
      return null;
    }

    // Hide recycled or archived photos from unauthenticated visitors (IDOR / Visibility guard)
    if (photo.status === PhotoStatusEnum.DELETE && !currentUserId) {
      return null;
    }

    if (photo.visibility === PhotoVisibilityEnum.ARCHIVED && !currentUserId) {
      return null;
    }

    // Cross-tenant IDOR guard: Non-admin users cannot access deleted or archived photos belonging to other users
    if (currentUserId && (photo.status === PhotoStatusEnum.DELETE || photo.visibility === PhotoVisibilityEnum.ARCHIVED)) {
      if (photo.userId !== currentUserId) {
        const [currentUser] = await readOrm
          .select({ type: userTab.type })
          .from(userTab)
          .where(eq(userTab.userId, currentUserId))
          .limit(1);
        if (currentUser?.type !== UserTypeEnum.ADMIN) {
          return null;
        }
      }
    }

    // Hide photos belonging to any archived album or standalone ALBUM_ONLY photos from unauthenticated visitors
    if (!currentUserId) {
      const archivedIds = await getArchivedAlbumIds();
      if (archivedIds.length > 0) {
        const [archivedAlbumRel] = await readOrm
          .select({ id: albumPhotoTab.id })
          .from(albumPhotoTab)
          .where(and(eq(albumPhotoTab.photoId, photoId), inArray(albumPhotoTab.albumId, archivedIds)))
          .limit(1);

        if (archivedAlbumRel) {
          return null;
        }
      }

      if (photo.visibility === PhotoVisibilityEnum.ALBUM_ONLY) {
        const [activeAlbumRel] = await readOrm
          .select({ id: albumPhotoTab.id })
          .from(albumPhotoTab)
          .innerJoin(albumTab, eq(albumTab.albumId, albumPhotoTab.albumId))
          .where(and(eq(albumPhotoTab.photoId, photoId), eq(albumTab.isArchived, 0)))
          .limit(1);

        if (!activeAlbumRel) {
          return null;
        }
      }
    }

    const [fileStorageList, exifRow, files, albumMap] = await Promise.all([
      storageService.getStorageList(),
      exifService.getByPhotoId(photoId),
      fileService.listByPhotoId(photoId),
      albumService.listAlbumMapByPhotoIds([photoId]),
    ]);
    const fileStorage = fileStorageList.find((item: any) => item.storageId === photo.storageId);
    const domain = formatHttpUrl(fileStorage?.domain);

    return this.toPhotoVo(photo, files, fileStorage, domain, exifRow, currentUserId, albumMap.get(photoId) ?? []);
  },

  // Retrieve original photo buffer from storage for watermarking or server-side processing.
  async getOriginalPhotoBuffer(photoId: string): Promise<{ buffer: Buffer; fileName: string; contentType: string } | null> {
    const [photo] = await readOrm
      .select()
      .from(photoTab)
      .where(eq(photoTab.photoId, photoId))
      .limit(1);

    if (!photo || !photo.storageId) return null;

    const files = await fileService.listByPhotoId(photoId);
    const originalFile = files.find((f) => f.type === FileTypeEnum.ORIGINAL) || files[0];
    if (!originalFile?.key) return null;

    const obj = await storage.get(originalFile.key, photo.storageId);
    if (!obj?.body) return null;

    const buffer = await readStorageBodyToBuffer(obj.body);

    return {
      buffer,
      fileName: photo.name,
      contentType: originalFile.fileType || 'image/jpeg',
    };
  },

  // Rotate photo physically (regenerating derivatives with cache-busting keys) or persist video rotation orientation.
  async rotatePhoto(params: PhotoRotateBo, userId?: string): Promise<PhotoVo> {
    const cleanPhotoId = params.photoId?.trim();
    if (!cleanPhotoId) {
      throw new BizError('photo.selectRequired');
    }

    const parsedAngle = normalizeRotationAngle(params.angle);
    const mode = params.mode === 'absolute' ? 'absolute' : 'delta';

    const whereList = [eq(photoTab.photoId, cleanPhotoId)];
    if (userId) {
      whereList.push(eq(photoTab.userId, userId));
    }

    const [photo] = await readOrm
      .select()
      .from(photoTab)
      .where(and(...whereList))
      .limit(1);

    if (!photo) {
      throw new BizError('photo.notFound', 404);
    }

    const isVideo = Boolean(photo.type?.startsWith('video/'));

    if (isVideo) {
      const currentRotation = ((photo.rotation ?? 0) % 360 + 360) % 360;
      const targetRotation = mode === 'absolute'
        ? parsedAngle
        : normalizeRotationAngle(currentRotation + parsedAngle);

      if (targetRotation !== (photo.rotation ?? 0)) {
        await orm
          .update(photoTab)
          .set({ rotation: targetRotation })
          .where(eq(photoTab.photoId, cleanPhotoId));

        invalidatePhotoFastPathCache();
        invalidateAlbumFastPathCache();
        void syncService.bump('photo');
      }

      const updated = await this.getById(cleanPhotoId, userId);
      if (!updated) {
        throw new BizError('photo.notFound', 404);
      }
      return updated;
    }

    const currentRotation = ((photo.rotation ?? 0) % 360 + 360) % 360;
    const effectiveAngle = mode === 'absolute'
      ? normalizeRotationAngle((((parsedAngle - currentRotation) % 360) + 360) % 360)
      : parsedAngle;

    if (effectiveAngle === 0) {
      if ((photo.rotation ?? 0) !== 0) {
        await orm
          .update(photoTab)
          .set({ rotation: 0 })
          .where(eq(photoTab.photoId, cleanPhotoId));
        invalidatePhotoFastPathCache();
        invalidateAlbumFastPathCache();
        void syncService.bump('photo');
      }
      const existing = await this.getById(cleanPhotoId, userId);
      if (!existing) {
        throw new BizError('photo.notFound', 404);
      }
      return existing;
    }

    if (!photo.storageId) {
      throw new BizError('storage.notFound');
    }

    const files = await fileService.listByPhotoId(cleanPhotoId);
    const originalFile = files.find((f) => f.type === FileTypeEnum.ORIGINAL);
    const previewFile = files.find((f) => f.type === FileTypeEnum.PREVIEW);
    const thumbnailFile = files.find((f) => f.type === FileTypeEnum.THUMBNAIL);
    const sourceFile = originalFile || previewFile || files[0];

    if (!sourceFile?.key) {
      throw new BizError('s3.readFailed');
    }

    const obj = await storage.get(sourceFile.key, photo.storageId);
    if (!obj?.body) {
      throw new BizError('s3.readFailed');
    }

    const sourceBuffer = await readStorageBodyToBuffer(obj.body);
    const images = await rotatePhotoImages(sourceBuffer, effectiveAngle, sourceFile.fileType || photo.type);
    const nextChecksum = createHash('sha256').update(images.optimizedOriginalBuffer).digest('hex');

    // Generate brand-new derivative keys so immutable Edge CDN caches bust immediately.
    const cacheBustTag = `${cleanPhotoId}_r${Date.now().toString(36)}`;
    const thumbExt = images.thumbnailType === 'image/avif' ? 'avif' : 'webp';
    const nextPreviewKey = buildPreviewKey(nextChecksum, cacheBustTag);
    const nextThumbnailKey = buildThumbnailKey(nextChecksum, cacheBustTag, thumbExt);
    const nextOriginalKey = originalFile?.key ?? buildPhotoKey(nextChecksum, photo.name);

    await storage.put(
      [
        { key: nextOriginalKey, body: images.optimizedOriginalBuffer, type: images.optimizedOriginalType },
        { key: nextPreviewKey, body: images.previewBuffer, type: 'image/jpeg' },
        { key: nextThumbnailKey, body: images.thumbnailBuffer, type: images.thumbnailType || 'image/avif' },
      ],
      photo.storageId
    );

    const nextTypeDesc = images.optimizedOriginalType === 'image/jpeg' && photo.type !== images.optimizedOriginalType
      ? 'jpg'
      : photo.typeDesc;

    await orm
      .update(photoTab)
      .set({
        width: images.width,
        height: images.height,
        size: images.optimizedOriginalSize,
        type: images.optimizedOriginalType,
        typeDesc: nextTypeDesc,
        thumbHash: images.thumbHash,
        checksum: nextChecksum,
        rotation: 0,
      })
      .where(eq(photoTab.photoId, cleanPhotoId));

    const newFileRecords: FileInto[] = [];
    const upsertFileRecord = async (
      existing: PhotoFile | undefined,
      fileTypeEnum: number,
      key: string,
      mimeType: string,
      size: number
    ) => {
      if (existing?.fileId) {
        await orm
          .update(fileTab)
          .set({ key, fileType: mimeType, size })
          .where(eq(fileTab.fileId, existing.fileId));
      } else {
        newFileRecords.push({
          fileId: createId(),
          photoId: cleanPhotoId,
          key,
          type: fileTypeEnum,
          fileType: mimeType,
          size,
        });
      }
    };

    await upsertFileRecord(
      originalFile,
      FileTypeEnum.ORIGINAL,
      nextOriginalKey,
      images.optimizedOriginalType,
      images.optimizedOriginalSize
    );
    await upsertFileRecord(
      previewFile,
      FileTypeEnum.PREVIEW,
      nextPreviewKey,
      'image/jpeg',
      images.previewBuffer.length
    );
    await upsertFileRecord(
      thumbnailFile,
      FileTypeEnum.THUMBNAIL,
      nextThumbnailKey,
      images.thumbnailType || 'image/avif',
      images.thumbnailBuffer.length
    );

    if (newFileRecords.length > 0) {
      await fileService.save(newFileRecords);
    }

    // Best-effort cleanup of replaced derivative objects after DB update
    const obsoleteKeys = [previewFile?.key, thumbnailFile?.key].filter(
      (k): k is string => Boolean(k && k !== nextPreviewKey && k !== nextThumbnailKey && k !== nextOriginalKey)
    );
    if (obsoleteKeys.length > 0) {
      await storage.delete(obsoleteKeys, photo.storageId).catch((err) => {
        console.warn('[PHOTO-ROTATE] Failed to delete stale derivative keys:', err);
      });
    }

    invalidatePhotoFastPathCache();
    invalidateAlbumFastPathCache();
    void syncService.bump('photo');

    const updated = await this.getById(cleanPhotoId, userId);
    if (!updated) {
      throw new BizError('photo.notFound', 404);
    }
    return updated;
  },

  // Batch update photo download protection status.
  async setAllowDownload(params: PhotoSetAllowDownloadBo, userId?: string): Promise<void> {
    if (!params.photoIds || !params.photoIds.length) {
      return;
    }

    const cleanPhotoIds = Array.from(new Set(params.photoIds.map((id) => id?.trim()).filter(Boolean)));
    if (!cleanPhotoIds.length) {
      return;
    }

    if (cleanPhotoIds.length > 500) {
      throw new BizError('photo.batchLimitExceeded');
    }

    const CHUNK_SIZE = 100;
    for (let i = 0; i < cleanPhotoIds.length; i += CHUNK_SIZE) {
      const chunk = cleanPhotoIds.slice(i, i + CHUNK_SIZE);
      const whereList = [inArray(photoTab.photoId, chunk)];
      if (userId) {
        whereList.push(eq(photoTab.userId, userId));
      }

      await orm
        .update(photoTab)
        .set({ allowDownload: params.allowDownload ? 1 : 0 })
        .where(and(...whereList));
    }

    invalidatePhotoFastPathCache();
  },

  // Batch update photo metadata (visibility, allowDownload, takenTime, GPS location).
  async batchEdit(params: PhotoBatchEditBo, userId?: string): Promise<void> {
    if (!params.photoIds?.length) {
      throw new BizError('photo.selectRequired');
    }
    if (params.photoIds.length > 500) {
      throw new BizError('photo.batchLimitExceeded');
    }

    // Strictly verify photo ownership (IDOR prevention)
    const CHUNK_SIZE = 100;
    const verifiedPhotoIds: string[] = [];
    for (let i = 0; i < params.photoIds.length; i += CHUNK_SIZE) {
      const chunk = params.photoIds.slice(i, i + CHUNK_SIZE);
      const selectWhere = [inArray(photoTab.photoId, chunk)];
      if (userId) {
        selectWhere.push(eq(photoTab.userId, userId));
      }

      const userPhotos = await orm
        .select({ photoId: photoTab.photoId })
        .from(photoTab)
        .where(and(...selectWhere));
      verifiedPhotoIds.push(...userPhotos.map((p) => p.photoId));
    }

    if (!verifiedPhotoIds.length) {
      return;
    }

    const updates: Record<string, any> = {};

    if (params.visibility !== undefined && params.visibility !== null) {
      updates.visibility = params.visibility;
      if (params.visibility === PhotoVisibilityEnum.ARCHIVED || params.visibility === PhotoVisibilityEnum.GALLERY_ONLY) {
        for (let i = 0; i < verifiedPhotoIds.length; i += CHUNK_SIZE) {
          const chunk = verifiedPhotoIds.slice(i, i + CHUNK_SIZE);
          await orm.update(albumPhotoTab)
            .set({ isPinned: 0, pinnedAt: null })
            .where(inArray(albumPhotoTab.photoId, chunk));

          await orm.update(albumTab)
            .set({ coverPhotoId: null, isManualCover: 0, updateTime: new Date().toISOString() })
            .where(inArray(albumTab.coverPhotoId, chunk));
        }
      }
    }

    if (params.allowDownload !== undefined && params.allowDownload !== null) {
      updates.allowDownload = params.allowDownload ? 1 : 0;
    }

    if (params.takenTime !== undefined) {
      if (params.takenTime) {
        const parsedTime = Date.parse(params.takenTime);
        if (isNaN(parsedTime)) {
          throw new BizError('param.invalid');
        }
        updates.takenTime = new Date(parsedTime).toISOString();
      } else {
        updates.takenTime = null;
      }
    }

    if (Object.keys(updates).length > 0) {
      for (let i = 0; i < verifiedPhotoIds.length; i += CHUNK_SIZE) {
        const chunk = verifiedPhotoIds.slice(i, i + CHUNK_SIZE);
        await orm
          .update(photoTab)
          .set(updates)
          .where(inArray(photoTab.photoId, chunk));
      }
    }

    // If name modifications are requested (set, prefix, suffix, replace)
    if (params.nameMode && params.nameMode !== ('unchanged' as any)) {
      const photos: { photoId: string; name: string | null }[] = [];
      for (let i = 0; i < verifiedPhotoIds.length; i += CHUNK_SIZE) {
        const chunk = verifiedPhotoIds.slice(i, i + CHUNK_SIZE);
        const chunkPhotos = await orm
          .select({ photoId: photoTab.photoId, name: photoTab.name })
          .from(photoTab)
          .where(inArray(photoTab.photoId, chunk));
        photos.push(...chunkPhotos);
      }

      for (let i = 0; i < photos.length; i++) {
        const photo = photos[i];
        const oldFullName = photo.name || '';
        const extMatch = oldFullName.match(/\.[^/.]+$/);
        const originalExt = extMatch ? extMatch[0] : '';
        const originalBase = oldFullName.replace(/\.[^/.]+$/, '');

        let newFullName = oldFullName;

        if (params.nameMode === 'set' && params.name) {
          const inputName = params.name.trim();
          if (photos.length === 1) {
            // Single photo: if user typed extension, keep it; otherwise preserve originalExt
            if (/\.[a-zA-Z0-9]+$/.test(inputName)) {
              newFullName = inputName;
            } else {
              newFullName = `${inputName}${originalExt}`;
            }
          } else {
            // Multiple photos: Check for {n} or {index} placeholders or append sequence number
            if (/\{n\}|\{index\}/i.test(inputName)) {
              const baseWithIndex = inputName.replace(/\{n\}|\{index\}/gi, String(i + 1));
              newFullName = /\.[a-zA-Z0-9]+$/.test(baseWithIndex)
                ? baseWithIndex
                : `${baseWithIndex}${originalExt}`;
            } else {
              const baseWithoutExt = inputName.replace(/\.[^/.]+$/, '');
              newFullName = `${baseWithoutExt}_${i + 1}${originalExt}`;
            }
          }
        } else if (params.nameMode === 'prefix' && params.name) {
          const prefix = params.name;
          newFullName = `${prefix}${originalBase}${originalExt}`;
        } else if (params.nameMode === 'suffix' && params.name) {
          const suffix = params.name;
          newFullName = `${originalBase}${suffix}${originalExt}`;
        } else if (params.nameMode === 'replace' && params.findText) {
          const find = params.findText;
          const replace = params.replaceText || '';
          const newBase = originalBase.replaceAll(find, replace);
          newFullName = `${newBase}${originalExt}`;
        }

        if (newFullName) {
          newFullName = sanitizeFileName(newFullName);
        }

        if (newFullName && newFullName !== oldFullName) {
          await orm
            .update(photoTab)
            .set({ name: newFullName })
            .where(eq(photoTab.photoId, photo.photoId));
        }
      }
    }

    // If latitude, longitude, or altitude is specified in batch edit, update EXIF GPS coordinates strictly on verified photos
    if (params.latitude !== undefined || params.longitude !== undefined || params.altitude !== undefined) {
      const parseCoord = (val: unknown, min: number, max: number): number | null => {
        if (val === null || val === undefined || val === '') return null;
        const n = typeof val === 'number' ? val : Number(val);
        return Number.isFinite(n) && n >= min && n <= max ? n : null;
      };

      const finalLat = params.latitude !== undefined ? parseCoord(params.latitude, -90, 90) : undefined;
      const finalLng = params.longitude !== undefined ? parseCoord(params.longitude, -180, 180) : undefined;
      const finalAlt = params.altitude !== undefined ? parseCoord(params.altitude, -10000, 100000) : undefined;

      await exifService.updateLocation(
        verifiedPhotoIds,
        finalLat !== undefined ? finalLat : null,
        finalLng !== undefined ? finalLng : null,
        finalAlt !== undefined ? finalAlt : null
      );
    }

    invalidatePhotoFastPathCache();
    void syncService.bump('photo');
  },

  // Get the specified type of storage from the file list key.
  getFileKey(files: PhotoFile[], type: number): string | null {
    return files.find((file: any) => file.type === type)?.key ?? null;
  },

  // Store information and files key Merge into photo return object.
  toPhotoVo(
    photo: Photo,
    files: PhotoFile[],
    fileStorage?: Storage,
    domain?: string,
    exifRow: Exif | null = null,
    currentUserId?: string,
    albums?: { albumId: string; name: string }[],
    isPinned?: boolean,
    isGridList = false
  ): PhotoVo {
    const rawKey = this.getFileKey(files, FileTypeEnum.ORIGINAL) ?? '';
    const preview = this.getFileKey(files, FileTypeEnum.PREVIEW) ?? '';
    const thumbnail = this.getFileKey(files, FileTypeEnum.THUMBNAIL) ?? '';
    const isVideo = Boolean(photo.type?.startsWith('video/'));
    const videoPreviewKey = isVideo ? this.getFileKey(files, FileTypeEnum.THUMBNAIL_VIDEO) : null;
    const videoPreview = videoPreviewKey
      ? (domain ? toMediaUrl(videoPreviewKey, domain) : toProxyMediaUrl(videoPreviewKey))
      : null;

    // Raw photo original key is exclusively available to authenticated Admin or when explicitly allowed for download.
    // For public guests, key is masked as null so original raw photo is not leaked unless allowDownload === 1.
    // For videos, rawKey is required for streaming video playback.
    const isAllowed = isVideo || Boolean(currentUserId) || photo.allowDownload === 1;
    // Protected photo originals always traverse the same-origin authorization proxy; the CDN only serves derivatives.
    // For videos and derivatives, deliver directly via Cloudflare Worker Media Gateway to eliminate Vercel serverless execution & transfer.
    const key = isAllowed && rawKey
      ? (domain ? toMediaUrl(rawKey, domain) : toProxyMediaUrl(rawKey))
      : null;
    const isGpsPubliclyHidden = Boolean(!currentUserId && settingService.isPublicGpsHidden());
    const isLocationIgnored = (exifRow?.latitude === 999 && exifRow?.longitude === 999) || isGpsPubliclyHidden;
    const latitude = isLocationIgnored ? null : (exifRow?.latitude ?? null);
    const longitude = isLocationIgnored ? null : (exifRow?.longitude ?? null);
    const altitude = isLocationIgnored ? null : (exifRow?.altitude ?? null);

    let sanitizedExif = exifRow?.exif ?? null;
    if (sanitizedExif) {
      try {
        const parsed = typeof sanitizedExif === 'string' ? JSON.parse(sanitizedExif) : sanitizedExif;
        if (parsed && typeof parsed === 'object') {
          // Whitelist essential viewer/display keys to eliminate bloated vendor maker notes,
          // ICC profile binary dumps, and redundant metadata, cutting API JSON payload by 50-70%.
          const leanExif: Record<string, unknown> = {};
          const ALLOWED_EXIF_KEYS = [
            'Make', 'Model', 'LensMake', 'LensModel', 'Software',
            'ExposureTime', 'FNumber', 'FocalLength', 'ISO',
            'TimeZoneOffset', 'OffsetTimeOriginal', 'OffsetTime', 'OffsetTimeDigitized',
            'Duration', 'DateTimeOriginal', 'CreateDate',
            'ColorSpace', 'ProfileDescription',
            'ExposureBiasValue', 'ExposureCompensation',
          ];

          for (const k of ALLOWED_EXIF_KEYS) {
            if (parsed[k] !== undefined && parsed[k] !== null && parsed[k] !== '') {
              leanExif[k] = parsed[k];
            }
          }

          // If location is not ignored, preserve GPS coordinates in EXIF payload
          if (!isLocationIgnored) {
            if (parsed.GPSLatitude !== undefined) leanExif.GPSLatitude = parsed.GPSLatitude;
            if (parsed.GPSLongitude !== undefined) leanExif.GPSLongitude = parsed.GPSLongitude;
            if (parsed.GPSAltitude !== undefined) leanExif.GPSAltitude = parsed.GPSAltitude;
          }

          sanitizedExif = Object.keys(leanExif).length > 0 ? JSON.stringify(leanExif) : null;
        }
      } catch {
        sanitizedExif = null;
      }
    }

    const voPayload: PhotoVo = {
      ...photo,
      exif: sanitizedExif,
      latitude,
      longitude,
      altitude,
      key,
      preview: toMediaUrl(preview, domain) ?? '',
      thumbnail: toMediaUrl(thumbnail, domain) ?? '',
      videoPreview: videoPreview || undefined,
      storageName: fileStorage?.name ?? null,
      storageTypeDesc: fileStorage
        ? StorageTypeOptions.find((item: any) => item.value === fileStorage.type)?.label ?? null
        : null,
      albums: albums ?? [],
      isPinned: isPinned ?? Boolean((photo as any).isPinned === 1 || (photo as any).isPinned === true),
      isLocationIgnored: isLocationIgnored || undefined,
    };

    if (!currentUserId) {
      delete voPayload.userId;
      delete voPayload.storageId;
      delete voPayload.checksum;
      delete voPayload.recycleTime;
    }

    return voPayload;
  },

  // Read photos from uploaded files buffer and name, size, type.
  async readPhotoUpload(file: File): Promise<{ buffer: Buffer; name: string; size: number; type: string }> {
    // Enforce file size limit to prevent DoS via oversized uploads (MED-02)
    const MAX_FILE_SIZE = 200 * 1024 * 1024; // 200MB
    if (file.size > MAX_FILE_SIZE) {
      throw new BizError('photo.fileTooLarge');
    }

    const buffer = Buffer.from(await file.arrayBuffer());

    // Allowed MIME types (server-side allowlist — do not trust client Content-Type)
    const ALLOWED_MIME_TYPES = new Set([
      'image/jpeg', 'image/jpg', 'image/png', 'image/gif',
      'image/webp', 'image/avif', 'image/heic', 'image/heif',
      'image/tiff', 'image/bmp',
    ]);

    // Magic byte signatures for supported image types (CRIT-02)
    const MAGIC_SIGNATURES: [number[], string][] = [
      [[0xFF, 0xD8], 'image/jpeg'],
      [[0x89, 0x50, 0x4E, 0x47], 'image/png'],
      [[0x47, 0x49, 0x46], 'image/gif'],
      [[0x52, 0x49, 0x46, 0x46], 'image/webp'], // RIFF....WEBP
      [[0x00, 0x00, 0x00], 'image/heic'],         // ftyp box (loose check)
      [[0x49, 0x49, 0x2A, 0x00], 'image/tiff'],   // TIFF little-endian
      [[0x4D, 0x4D, 0x00, 0x2A], 'image/tiff'],   // TIFF big-endian
      [[0x42, 0x4D], 'image/bmp'],
    ];

    // Detect MIME type from magic bytes
    let detectedMime = MAGIC_SIGNATURES.find(([sig]) =>
      sig.every((byte, i) => buffer[i] === byte)
    )?.[1] ?? null;

    // Check for AVIF ftyp header
    if (!detectedMime && buffer.length >= 12 && buffer.toString('ascii', 4, 12).includes('ftyp')) {
      detectedMime = 'image/avif';
    }

    // Special check for WebP: must have WEBP marker at offset 8
    const isWebP = detectedMime === 'image/webp' &&
      buffer.length >= 12 &&
      buffer.toString('ascii', 8, 12) === 'WEBP';

    const isValidMagic = detectedMime !== null && (detectedMime !== 'image/webp' || isWebP);

    if (!isValidMagic) {
      throw new BizError('photo.invalidFileType');
    }

    // Also reject if client-declared MIME is not in allowlist (defense in depth)
    const declaredMime = (file.type || '').toLowerCase().split(';')[0].trim();
    if (declaredMime && !ALLOWED_MIME_TYPES.has(declaredMime)) {
      throw new BizError('photo.invalidFileType');
    }

    // Deep Image Sanitization: Scan binary buffer for malicious polyglot / script payloads
    scanPhotoBufferForPolyglot(buffer, file.name);

    return {
      buffer,
      name: sanitizeFileName(file.name.trim()),
      size: file.size,
      type: detectedMime || declaredMime || 'application/octet-stream',
    };
  },

  // Auto-detect duplicate photos based on visual similarity (thumbHash), checksum, or dimensions+size (optionally within an album).
  async findDuplicateGroups(userId?: string, albumId?: string): Promise<PhotoDuplicateGroupVo[]> {
    const cacheKey = `${userId || 'all'}:${albumId || 'global'}`;
    const cached = duplicateGroupsCache.get(cacheKey);
    if (cached && Date.now() < cached.expires) {
      return cached.data;
    }

    // IDOR protection: When querying duplicates within a specific album, verify album ownership
    if (albumId && userId) {
      const [album] = await readOrm
        .select({ albumId: albumTab.albumId })
        .from(albumTab)
        .where(and(eq(albumTab.albumId, albumId), eq(albumTab.userId, userId)))
        .limit(1);
      if (!album) {
        return [];
      }
    }

    const whereList = [eq(photoTab.status, PhotoStatusEnum.NORMAL)];
    if (userId) {
      whereList.push(eq(photoTab.userId, userId));
    }

    let list: Photo[] = [];
    if (albumId) {
      const rows = await readOrm
        .select({ photo: photoTab })
        .from(photoTab)
        .innerJoin(albumPhotoTab, eq(photoTab.photoId, albumPhotoTab.photoId))
        .where(and(eq(albumPhotoTab.albumId, albumId), ...whereList))
        .orderBy(desc(photoTab.takenTime), desc(photoTab.photoId))
        .limit(2000);
      list = rows.map((r: any) => r.photo);
    } else {
      list = await readOrm
        .select()
        .from(photoTab)
        .where(and(...whereList))
        .orderBy(desc(photoTab.takenTime), desc(photoTab.photoId))
        .limit(2000);
    }

    if (!list.length) {
      duplicateGroupsCache.set(cacheKey, { data: [], expires: Date.now() + 60000 });
      return [];
    }

    // Isolate media types: photos ONLY compare with photos, videos ONLY compare with videos
    const isVideoItem = (p: Photo) => p.type?.startsWith('video/') || false;

    // Cluster helper: complete-linkage / clique clustering
    // Every member added to a cluster must satisfy the pairwise similarity threshold with ALL members of that cluster.
    // This strictly eliminates transitive chaining (A ~ B ~ C ~ D false positives).
    const clusters: { ids: string[]; reasons: Set<string>; hasExact: boolean }[] = [];

    const getClusterForId = (id: string) => clusters.find(c => c.ids.includes(id));

    const mergeClusters = (c1: (typeof clusters)[0], c2: (typeof clusters)[0]) => {
      for (const id of c2.ids) {
        if (!c1.ids.includes(id)) c1.ids.push(id);
      }
      for (const r of c2.reasons) {
        c1.reasons.add(r);
      }
      if (c2.hasExact) c1.hasExact = true;
      const idx = clusters.indexOf(c2);
      if (idx !== -1) clusters.splice(idx, 1);
    };

    const addExactPair = (id1: string, id2: string, reason: string) => {
      const c1 = getClusterForId(id1);
      const c2 = getClusterForId(id2);
      if (!c1 && !c2) {
        clusters.push({ ids: [id1, id2], reasons: new Set([reason]), hasExact: true });
      } else if (c1 && !c2) {
        c1.ids.push(id2);
        c1.reasons.add(reason);
        c1.hasExact = true;
      } else if (!c1 && c2) {
        c2.ids.push(id1);
        c2.reasons.add(reason);
        c2.hasExact = true;
      } else if (c1 && c2 && c1 !== c2) {
        mergeClusters(c1, c2);
        c1.reasons.add(reason);
        c1.hasExact = true;
      }
    };

    // 1. Group by Cryptographic Checksum (100% Exact Binary Match)
    const checksumMap = new Map<string, string[]>();
    for (const p of list) {
      if (p.checksum) {
        const arr = checksumMap.get(p.checksum) ?? [];
        arr.push(p.photoId);
        checksumMap.set(p.checksum, arr);
      }
    }
    for (const [, pIds] of checksumMap.entries()) {
      if (pIds.length >= 2) {
        for (let i = 1; i < pIds.length; i++) {
          addExactPair(pIds[0], pIds[i], 'Identical Checksum');
        }
      }
    }

    // 2. Group by Exact File Copy (Same Normalized Name + Dimensions)
    const fileCopyMap = new Map<string, string[]>();
    for (const p of list) {
      if (p.name && p.width && p.height) {
        const cleanName = this.stripCopySuffix(p.name);
        if (cleanName.length >= 3) {
          const key = `${isVideoItem(p) ? 'v' : 'i'}:${cleanName}:${p.width}x${p.height}`;
          const arr = fileCopyMap.get(key) ?? [];
          arr.push(p.photoId);
          fileCopyMap.set(key, arr);
        }
      }
    }
    for (const [, pIds] of fileCopyMap.entries()) {
      if (pIds.length >= 2) {
        for (let i = 1; i < pIds.length; i++) {
          addExactPair(pIds[0], pIds[i], 'Exact Duplicate File Copy');
        }
      }
    }

    // 3. Group by Exact Resolution + Exact File Size (Same media type, exact dimensions & byte size)
    const resolutionSizeMap = new Map<string, string[]>();
    for (const p of list) {
      if (p.width && p.height && p.size) {
        const key = `${isVideoItem(p) ? 'v' : 'i'}:${p.width}x${p.height}:${p.size}`;
        const arr = resolutionSizeMap.get(key) ?? [];
        arr.push(p.photoId);
        resolutionSizeMap.set(key, arr);
      }
    }
    for (const [, pIds] of resolutionSizeMap.entries()) {
      if (pIds.length >= 2) {
        for (let i = 1; i < pIds.length; i++) {
          addExactPair(pIds[0], pIds[i], 'Identical Resolution & File Size');
        }
      }
    }

    // 4. Perceptual Visual Similarity Matching
    // Separate images and videos so they are NEVER matched against each other
    const imageList = list.filter(p => !isVideoItem(p) && p.thumbHash);
    const videoList = list.filter(p => isVideoItem(p) && p.thumbHash);

    const sigMap = new Map<string, VisualSignature>();
    for (const p of list) {
      if (p.thumbHash) {
        const sig = createVisualSignature(p.photoId, p.thumbHash);
        if (sig) sigMap.set(p.photoId, sig);
      }
    }

    // Helper to test if a candidate is compatible with an entire cluster
    const canJoinCluster = (cluster: (typeof clusters)[0], candidateId: string, minSim = 0.94): boolean => {
      const candSig = sigMap.get(candidateId);
      if (!candSig) return false;
      for (const memberId of cluster.ids) {
        if (memberId === candidateId) continue;
        const memberSig = sigMap.get(memberId);
        if (!memberSig) return false;
        const sim = calculateVisualSimilarity(memberSig, candSig);
        if (sim < minSim) return false;
      }
      return true;
    };

    // Pre-sort imageList by aspect ratio to enable O(N log N + N*k) early pruning window
    const validImageList = imageList
      .filter((p) => sigMap.has(p.photoId))
      .sort((a, b) => (sigMap.get(a.photoId)!.aspectRatio - sigMap.get(b.photoId)!.aspectRatio));

    // Pairwise visual match for images with early aspect ratio window break
    for (let i = 0; i < validImageList.length; i++) {
      const pA = validImageList[i];
      const sigA = sigMap.get(pA.photoId)!;

      for (let j = i + 1; j < validImageList.length; j++) {
        const pB = validImageList[j];
        const sigB = sigMap.get(pB.photoId)!;

        // Early break: since validImageList is sorted by aspectRatio ascending,
        // once (sigB.aspectRatio - sigA.aspectRatio) / sigB.aspectRatio exceeds tolerance (0.035),
        // all subsequent items will also exceed tolerance.
        const maxAr = Math.max(sigA.aspectRatio, sigB.aspectRatio);
        if (maxAr > 0 && (sigB.aspectRatio - sigA.aspectRatio) / maxAr > 0.035) {
          break;
        }

        const sim = calculateVisualSimilarity(sigA, sigB);
        if (sim >= 0.965) {
          const cA = getClusterForId(pA.photoId);
          const cB = getClusterForId(pB.photoId);

          if (!cA && !cB) {
            clusters.push({ ids: [pA.photoId, pB.photoId], reasons: new Set(['Visual Similarity (Perceptual Match)']), hasExact: false });
          } else if (cA && !cB) {
            if (canJoinCluster(cA, pB.photoId)) {
              cA.ids.push(pB.photoId);
              cA.reasons.add('Visual Similarity (Perceptual Match)');
            }
          } else if (!cA && cB) {
            if (canJoinCluster(cB, pA.photoId)) {
              cB.ids.push(pA.photoId);
              cB.reasons.add('Visual Similarity (Perceptual Match)');
            }
          } else if (cA && cB && cA !== cB) {
            // Verify all cross-pairs satisfy clique similarity
            let allCompatible = true;
            for (const idA of cA.ids) {
              if (!canJoinCluster(cB, idA)) {
                allCompatible = false;
                break;
              }
            }
            if (allCompatible) {
              mergeClusters(cA, cB);
              cA.reasons.add('Visual Similarity (Perceptual Match)');
            }
          }
        }
      }
    }

    // Pairwise visual match for videos (must match poster visual similarity >= 0.975 AND resolution)
    for (let i = 0; i < videoList.length; i++) {
      const vA = videoList[i];
      const sigA = sigMap.get(vA.photoId);
      if (!sigA) continue;

      for (let j = i + 1; j < videoList.length; j++) {
        const vB = videoList[j];
        if (vA.width !== vB.width || vA.height !== vB.height) continue;
        const sigB = sigMap.get(vB.photoId);
        if (!sigB) continue;

        const sim = calculateVisualSimilarity(sigA, sigB);
        if (sim >= 0.975) {
          const cA = getClusterForId(vA.photoId);
          const cB = getClusterForId(vB.photoId);

          if (!cA && !cB) {
            clusters.push({ ids: [vA.photoId, vB.photoId], reasons: new Set(['Video Visual & Resolution Match']), hasExact: false });
          } else if (cA && !cB) {
            if (canJoinCluster(cA, vB.photoId, 0.95)) {
              cA.ids.push(vB.photoId);
              cA.reasons.add('Video Visual & Resolution Match');
            }
          } else if (!cA && cB) {
            if (canJoinCluster(cB, vA.photoId, 0.95)) {
              cB.ids.push(vA.photoId);
              cB.reasons.add('Video Visual & Resolution Match');
            }
          } else if (cA && cB && cA !== cB) {
            let allCompatible = true;
            for (const idA of cA.ids) {
              if (!canJoinCluster(cB, idA, 0.95)) {
                allCompatible = false;
                break;
              }
            }
            if (allCompatible) {
              mergeClusters(cA, cB);
              cA.reasons.add('Video Visual & Resolution Match');
            }
          }
        }
      }
    }

    // Filter clusters that actually have 2 or more duplicate items
    const validClusters = clusters.filter(c => c.ids.length >= 2);
    if (!validClusters.length) {
      return [];
    }

    // Lazy metadata loading: Fetch EXIF, files, and albums ONLY for photos in identified duplicate clusters
    // Reduces database I/O and serverless memory consumption by ~95% compared to upfront full-catalog scanning.
    const duplicatePhotoIds = Array.from(new Set(validClusters.flatMap(c => c.ids)));
    const duplicatePhotoMap = new Map<string, Photo>(
      list.filter(p => duplicatePhotoIds.includes(p.photoId)).map(p => [p.photoId, p])
    );

    const fileStorageList = await storageService.getStorageList();
    const [exifMap, fileMap, albumMap] = await Promise.all([
      exifService.listByPhotoIds(duplicatePhotoIds),
      fileService.listByPhotoIds(duplicatePhotoIds),
      albumService.listAlbumMapByPhotoIds(duplicatePhotoIds),
    ]);

    const photoVoMap = new Map<string, PhotoVo>();
    for (const photoId of duplicatePhotoIds) {
      const photo = duplicatePhotoMap.get(photoId);
      if (!photo) continue;
      const fileStorage = fileStorageList.find((item: any) => item.storageId === photo.storageId);
      const domain = formatHttpUrl(fileStorage?.domain);
      const vo = this.toPhotoVo(
        photo,
        fileMap.get(photo.photoId) ?? [],
        fileStorage,
        domain,
        exifMap.get(photo.photoId) ?? null,
        userId,
        albumMap.get(photo.photoId) ?? []
      );
      photoVoMap.set(photo.photoId, vo);
    }

    // Build final result groups with deterministic IDs
    const resultGroups: PhotoDuplicateGroupVo[] = [];

    for (const cluster of clusters) {
      if (cluster.ids.length >= 2) {
        const photos = cluster.ids
          .map((id) => photoVoMap.get(id))
          .filter((p): p is PhotoVo => Boolean(p));

        if (photos.length >= 2) {
          const sortedPhotoIds = photos.map(p => p.photoId).sort();
          const groupHash = createHash('sha1').update(sortedPhotoIds.join(',')).digest('hex').slice(0, 16);
          const groupId = `dup-${groupHash}`;

          resultGroups.push({
            groupId,
            similarityType: cluster.hasExact ? 'checksum' : 'visual',
            photos,
          });
        }
      }
    }

    // Sort groups deterministically: largest duplicate clusters first, then newest takenTime
    resultGroups.sort((a, b) => {
      if (b.photos.length !== a.photos.length) {
        return b.photos.length - a.photos.length;
      }
      const timeA = a.photos[0]?.takenTime ? new Date(a.photos[0].takenTime).getTime() : 0;
      const timeB = b.photos[0]?.takenTime ? new Date(b.photos[0].takenTime).getTime() : 0;
      return timeB - timeA;
    });

    duplicateGroupsCache.set(cacheKey, { data: resultGroups, expires: Date.now() + 60000 });
    return resultGroups;
  },

  // Query all geotagged photos with valid GPS coordinates for the interactive photo map explorer.
  async getMapPhotos(userId?: string): Promise<PhotoVo[]> {
    const isAdmin = await resolveIsAdminUser(userId);
    if (!isAdmin && settingService.isPublicGpsHidden()) {
      return [];
    }

    const whereConditions = [
      eq(photoTab.status, PhotoStatusEnum.NORMAL),
      isNotNull(exifTab.latitude),
      isNotNull(exifTab.longitude),
      sql`${exifTab.latitude} BETWEEN -90 AND 90`,
      sql`${exifTab.longitude} BETWEEN -180 AND 180`,
      ...(isAdmin
        ? []
        : [
          or(
            inArray(photoTab.visibility, [PhotoVisibilityEnum.BOTH, PhotoVisibilityEnum.GALLERY_ONLY]),
            isNull(photoTab.visibility)
          )!,
        ]),
    ];

    const archivedIds = await getArchivedAlbumIds();
    if (archivedIds.length > 0) {
      whereConditions.push(
        sql`NOT EXISTS (
          SELECT 1 FROM ${albumPhotoTab}
          WHERE ${albumPhotoTab.photoId} = ${photoTab.photoId}
          AND ${inArray(albumPhotoTab.albumId, archivedIds)}
        )`
      );
    }
    const baseWhere = and(...whereConditions);

    const rows = await readOrm
      .select({
        ...getTableColumns(photoTab),
        latitude: exifTab.latitude,
        longitude: exifTab.longitude,
        altitude: exifTab.altitude,
      })
      .from(photoTab)
      .innerJoin(exifTab, eq(photoTab.photoId, exifTab.photoId))
      .where(baseWhere)
      .orderBy(desc(photoTab.takenTime), desc(photoTab.createTime))
      .limit(3000);

    if (!rows.length) {
      return [];
    }

    const photoIds = rows.map((r: any) => r.photoId);
    const [fileStorageList, fileMap, albumMap] = await Promise.all([
      storageService.getStorageList(),
      fileService.listByPhotoIds(photoIds),
      albumService.listAlbumMapByPhotoIds(photoIds),
    ]);

    return rows.map((photo: any) => {
      const fileStorage = fileStorageList.find((item: any) => item.storageId === photo.storageId);
      const domain = formatHttpUrl(fileStorage?.domain);

      const exifRow = {
        exif: null,
        latitude: photo.latitude,
        longitude: photo.longitude,
        altitude: photo.altitude,
      };

      return this.toPhotoVo(
        photo,
        fileMap.get(photo.photoId) ?? [],
        fileStorage,
        domain,
        exifRow as any,
        userId,
        albumMap.get(photo.photoId) ?? [],
        false,
        true // isGridList: lightweight EXIF payload
      );
    });
  },

  // Query all photos that do NOT have GPS coordinates for Admin geotagging.
  async getUntaggedPhotos(userId?: string): Promise<PhotoVo[]> {
    const baseWhere = and(
      eq(photoTab.status, PhotoStatusEnum.NORMAL),
      or(isNull(exifTab.latitude), isNull(exifTab.longitude)),
      sql`COALESCE(${exifTab.latitude}, 0) != 999`,
      userId
        ? undefined
        : or(
          inArray(photoTab.visibility, [PhotoVisibilityEnum.BOTH, PhotoVisibilityEnum.GALLERY_ONLY]),
          isNull(photoTab.visibility)
        )
    );

    const rows = await readOrm
      .select({
        ...getTableColumns(photoTab),
        latitude: exifTab.latitude,
        longitude: exifTab.longitude,
        altitude: exifTab.altitude,
      })
      .from(photoTab)
      .leftJoin(exifTab, eq(photoTab.photoId, exifTab.photoId))
      .where(baseWhere)
      .orderBy(desc(photoTab.takenTime), desc(photoTab.createTime))
      .limit(1000);

    if (!rows.length) {
      return [];
    }

    const photoIds = rows.map((r: any) => r.photoId);
    const [fileStorageList, fileMap, albumMap] = await Promise.all([
      storageService.getStorageList(),
      fileService.listByPhotoIds(photoIds),
      albumService.listAlbumMapByPhotoIds(photoIds),
    ]);

    return rows.map((photo: any) => {
      const fileStorage = fileStorageList.find((item: any) => item.storageId === photo.storageId);
      const domain = formatHttpUrl(fileStorage?.domain);

      const exifRow = {
        exif: null,
        latitude: photo.latitude,
        longitude: photo.longitude,
        altitude: photo.altitude,
      };

      return this.toPhotoVo(
        photo,
        fileMap.get(photo.photoId) ?? [],
        fileStorage,
        domain,
        exifRow as any,
        userId,
        albumMap.get(photo.photoId) ?? [],
        false,
        true // isGridList: lightweight EXIF payload
      );
    });
  },

  // High-performance single-pass SQL aggregate query for Admin Media Management summary metrics.
  async getInventoryStats(userId: string): Promise<{
    total: number;
    totalBytes: number;
    publicPhotos: number;
    albumOnlyPhotos: number;
    archivedPhotos: number;
    geotaggedPhotos: number;
  }> {
    const [statsRow] = await readOrm
      .select({
        total: count(photoTab.photoId),
        totalBytes: sql<number>`COALESCE(SUM(${photoTab.size}), 0)`,
        publicPhotos: sql<number>`COALESCE(COUNT(*) FILTER (WHERE ${photoTab.visibility} IN (${PhotoVisibilityEnum.BOTH}, ${PhotoVisibilityEnum.GALLERY_ONLY}) OR ${photoTab.visibility} IS NULL), 0)`,
        albumOnlyPhotos: sql<number>`COALESCE(COUNT(*) FILTER (WHERE ${photoTab.visibility} = ${PhotoVisibilityEnum.ALBUM_ONLY}), 0)`,
        archivedPhotos: sql<number>`COALESCE(COUNT(*) FILTER (WHERE ${photoTab.visibility} = ${PhotoVisibilityEnum.ARCHIVED}), 0)`,
        geotaggedPhotos: sql<number>`COALESCE(COUNT(*) FILTER (WHERE ${exifTab.latitude} IS NOT NULL AND ${exifTab.longitude} IS NOT NULL AND ${exifTab.latitude} != 999), 0)`,
      })
      .from(photoTab)
      .leftJoin(exifTab, eq(photoTab.photoId, exifTab.photoId))
      .where(eq(photoTab.status, PhotoStatusEnum.NORMAL));

    return {
      total: Number(statsRow?.total ?? 0),
      totalBytes: Number(statsRow?.totalBytes ?? 0),
      publicPhotos: Number(statsRow?.publicPhotos ?? 0),
      albumOnlyPhotos: Number(statsRow?.albumOnlyPhotos ?? 0),
      archivedPhotos: Number(statsRow?.archivedPhotos ?? 0),
      geotaggedPhotos: Number(statsRow?.geotaggedPhotos ?? 0),
    };
  },

  // Fetch landing page infinite gallery images: guarantees up to LANDING_PRIORITY_MAX_COUNT (50) admin-selected priority photos mixed randomly with other public images.
  async getLandingPhotos(size = 70): Promise<PageVo<PhotoVo>> {
    const targetSize = Math.max(10, Math.min(100, Math.floor(size || 70)));
    const [priorityIds, eligibleIds, totalRow] = await Promise.all([
      settingService.getLandingPriorityPhotoIds(),
      this.randomIdList({ excludeVideos: true }),
      readOrm
        .select({ total: count() })
        .from(photoTab)
        .where(eq(photoTab.status, PhotoStatusEnum.NORMAL)),
    ]);

    const accurateTotal = Number(totalRow?.[0]?.total ?? eligibleIds.length);

    if (eligibleIds.length === 0) {
      return { list: [], total: 0 };
    }

    const targetIds = mergeLandingPhotoIds(priorityIds, eligibleIds, targetSize);
    if (targetIds.length === 0) {
      return { list: [], total: accurateTotal };
    }

    const res = await this.list({
      size: targetIds.length,
      photoIds: targetIds,
    });

    return {
      list: shuffleArray(res.list),
      total: accurateTotal,
    };
  },
};

export { photoService };
