/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars */
import { and, asc, count, desc, eq, inArray, isNull, max, ne, or, sql } from 'drizzle-orm';
import { createId } from '@/server/lib/id';
import { type Album, albumTab } from '@/server/entity/album';
import { albumPhotoTab } from '@/server/entity/album-photo';
import { photoTab } from '@/server/entity/photo';
import { orm, readOrm } from '@/server/infra/db';
import BizError from '@/server/error/biz-error';
import {
  type AlbumAddBo,
  type AlbumAddPhotoBo,
  type AlbumArchiveBo,
  type AlbumDeleteBo,
  type AlbumReorderBo,
  type AlbumRemovePhotoBo,
  type AlbumSetCoverBo,
  type AlbumSetNameBo,
  type AlbumTogglePinPhotoBo,
} from '@/server/entity/bo/album';
import { PhotoStatusEnum, PhotoVisibilityEnum } from '@/server/enums/photo-enum';
import { type AlbumVo, type AlbumAddPhotoResultVo } from '@/server/entity/vo/album';
import { storageService } from '@/server/service/storage-service';
import { formatHttpUrl, toMediaUrl } from '@/lib/url';
import { fileService } from '@/server/service/file-service';
import { FileTypeEnum } from '@/server/enums/file-enum';
import { invalidateMediaFileCache } from '@/server/lib/media-cache';
import { resolveIsAdminUser } from '@/server/lib/admin-role';
import { type File } from '@/server/entity/file';
import { syncService } from '@/server/service/sync-service';

// Calculate cover score for a photo based on metadata.
function calculateAlbumCoverScore(photo: {
  width: number | null;
  height: number | null;
  size: number;
  thumbHash?: string | null;
}): number {
  let score = 0;
  const width = photo.width ?? 0;
  const height = photo.height ?? 0;

  // 1. Orientation score (Landscape preference)
  if (width > 0 && height > 0) {
    if (width > height) {
      score += 30; // Landscape preferred!
    } else if (width === height) {
      score += 15; // Square
    } else {
      score += 5;  // Portrait
    }

    // 2. Aspect Ratio score (16:9, 3:2, 4:3 preferred)
    const ratio = width / height;
    if (ratio >= 1.3 && ratio <= 1.8) {
      score += 20; // Ideal aspect ratio for cover!
    } else if (ratio >= 1.2 && ratio <= 2.0) {
      score += 10;
    }

    // 3. Resolution & Dimensions score
    const pixels = width * height;
    if (pixels >= 8_000_000) {
      score += 20;
    } else if (pixels >= 2_000_000) {
      score += 10;
    }

    if (width >= 1920 || height >= 1080) {
      score += 15;
    }
  }

  // 4. Valid thumbnail hash
  if (photo.thumbHash) {
    score += 5;
  }

  return score;
}

// In-memory fast-path cache for public album lists (60s TTL)
const publicAlbumListCache = new Map<string, { data: AlbumVo[]; expires: number }>();

// In-memory cache for archived album IDs (60s TTL) to eliminate heavy correlated subqueries
let cachedArchivedAlbumIds: string[] | null = null;
let cachedArchivedAlbumIdsExpires = 0;

export async function getArchivedAlbumIds(): Promise<string[]> {
  if (cachedArchivedAlbumIds && Date.now() < cachedArchivedAlbumIdsExpires) {
    return cachedArchivedAlbumIds;
  }
  try {
    const rows = await readOrm
      .select({ albumId: albumTab.albumId })
      .from(albumTab)
      .where(eq(albumTab.isArchived, 1));
    cachedArchivedAlbumIds = rows.map((r) => r.albumId);
    cachedArchivedAlbumIdsExpires = Date.now() + 60_000;
    return cachedArchivedAlbumIds;
  } catch {
    if (!cachedArchivedAlbumIds) {
      cachedArchivedAlbumIds = [];
      cachedArchivedAlbumIdsExpires = Date.now() + 10_000;
    }
    return cachedArchivedAlbumIds;
  }
}

export function invalidateArchivedAlbumsCache(): void {
  cachedArchivedAlbumIds = null;
  cachedArchivedAlbumIdsExpires = 0;
}

function invalidateAlbumFastPathCache(): void {
  publicAlbumListCache.clear();
  invalidateArchivedAlbumsCache();
  invalidateMediaFileCache();
}

const albumService = {

  // Query the list of photo albums with automatic cover resolution.
  async list(userId?: string, isArchived: number = 0): Promise<AlbumVo[]> {
    const isAdmin = await resolveIsAdminUser(userId);
    if (isArchived === 1 && !isAdmin) {
      return [];
    }

    // Fast-path edge cache check for unauthenticated/non-admin public album queries
    const cacheKey = !isAdmin ? `album_list_${isArchived}` : null;
    if (cacheKey) {
      const entry = publicAlbumListCache.get(cacheKey);
      if (entry && Date.now() < entry.expires) {
        return entry.data;
      }
    }

    const albumConditions = [];
    if (isArchived === 1) {
      albumConditions.push(eq(albumTab.isArchived, 1));
    } else {
      albumConditions.push(or(eq(albumTab.isArchived, 0), isNull(albumTab.isArchived))!);
    }

    const albumList = await readOrm
      .select()
      .from(albumTab)
      .where(and(...albumConditions))
      .orderBy(asc(albumTab.sort), desc(albumTab.createTime));

    if (!albumList.length) {
      return [];
    }

    const wherePhotoList = [
      eq(photoTab.status, PhotoStatusEnum.NORMAL),
      or(
        inArray(photoTab.visibility, [PhotoVisibilityEnum.BOTH, PhotoVisibilityEnum.ALBUM_ONLY]),
        isNull(photoTab.visibility)
      )!
    ];
    if (isAdmin && userId) {
      wherePhotoList.push(eq(photoTab.userId, userId));
    }

    // For active albums (isArchived === 0), exclude photos that belong to any archived album
    if (isArchived === 0) {
      const archivedIds = await getArchivedAlbumIds();
      if (archivedIds.length > 0) {
        wherePhotoList.push(
          sql`NOT EXISTS (
            SELECT 1 FROM ${albumPhotoTab}
            WHERE ${albumPhotoTab.photoId} = ${photoTab.photoId}
            AND ${inArray(albumPhotoTab.albumId, archivedIds)}
          )`
        );
      }
    }

    // Parallel execution of album photo counts, cover candidates, and storage configuration
    const [albumCountRows, coverCandidates, fileStorageList] = await Promise.all([
      readOrm
        .select({
          albumId: albumPhotoTab.albumId,
          count: count(photoTab.photoId),
        })
        .from(albumPhotoTab)
        .innerJoin(photoTab, eq(albumPhotoTab.photoId, photoTab.photoId))
        .where(and(...wherePhotoList))
        .groupBy(albumPhotoTab.albumId),

      readOrm
        .select({
          albumId: albumPhotoTab.albumId,
          photoId: photoTab.photoId,
          name: photoTab.name,
          width: photoTab.width,
          height: photoTab.height,
          size: photoTab.size,
          thumbHash: photoTab.thumbHash,
          storageId: photoTab.storageId,
          takenTime: photoTab.takenTime
        })
        .from(albumPhotoTab)
        .innerJoin(photoTab, eq(albumPhotoTab.photoId, photoTab.photoId))
        .where(and(...wherePhotoList))
        .orderBy(desc(albumPhotoTab.isPinned), desc(photoTab.takenTime), desc(photoTab.photoId))
        .limit(500),

      storageService.getStorageList(),
    ]);

    const albumCountMap = new Map<string, number>(
      albumCountRows.map((r) => [r.albumId, Number(r.count || 0)])
    );

    const photosByAlbum = new Map<string, typeof coverCandidates>();
    for (const row of coverCandidates) {
      const existing = photosByAlbum.get(row.albumId) ?? [];
      existing.push(row);
      photosByAlbum.set(row.albumId, existing);
    }

    // 3. Ensure manual cover photos are resolved even if outside the 500 candidate window
    const missingManualCoverIds = albumList
      .filter((a) => a.isManualCover === 1 && a.coverPhotoId && !coverCandidates.some((p) => p.photoId === a.coverPhotoId))
      .map((a) => a.coverPhotoId!)
      .filter(Boolean);

    if (missingManualCoverIds.length > 0) {
      const manualCoverPhotos = await readOrm
        .select({
          albumId: albumPhotoTab.albumId,
          photoId: photoTab.photoId,
          name: photoTab.name,
          width: photoTab.width,
          height: photoTab.height,
          size: photoTab.size,
          thumbHash: photoTab.thumbHash,
          storageId: photoTab.storageId,
          takenTime: photoTab.takenTime
        })
        .from(albumPhotoTab)
        .innerJoin(photoTab, eq(albumPhotoTab.photoId, photoTab.photoId))
        .where(inArray(photoTab.photoId, missingManualCoverIds));

      for (const row of manualCoverPhotos) {
        const existing = photosByAlbum.get(row.albumId) ?? [];
        existing.push(row);
        photosByAlbum.set(row.albumId, existing);
      }
    }

    const albumCoverMap = new Map<
      string,
      {
        selectedCoverPhoto: (typeof coverCandidates)[0] | null;
        suggestedCoverPhoto: (typeof coverCandidates)[0] | null;
        photoTotal: number;
      }
    >();

    for (const album of albumList) {
      const albumPhotos = photosByAlbum.get(album.albumId) ?? [];

      let suggestedCoverPhoto: (typeof coverCandidates)[0] | null = null;
      if (albumPhotos.length) {
        const sorted = albumPhotos.slice().sort((a, b) => calculateAlbumCoverScore(b) - calculateAlbumCoverScore(a));
        suggestedCoverPhoto = sorted[0] ?? null;
      }

      let selectedCoverPhoto: (typeof coverCandidates)[0] | null = null;
      if (album.isManualCover === 1 && album.coverPhotoId) {
        selectedCoverPhoto = albumPhotos.find((p) => p.photoId === album.coverPhotoId) ?? suggestedCoverPhoto;
      } else {
        selectedCoverPhoto = suggestedCoverPhoto;
      }

      albumCoverMap.set(album.albumId, {
        selectedCoverPhoto,
        suggestedCoverPhoto,
        photoTotal: albumCountMap.get(album.albumId) ?? 0,
      });
    }

    // High-performance optimization: Only fetch files for the ~10-20 resolved cover photos,
    // rather than executing a massive SQL IN query across thousands of photos in all albums.
    const coverPhotoIds = Array.from(
      new Set(
        Array.from(albumCoverMap.values())
          .map((item) => item.selectedCoverPhoto?.photoId)
          .filter((id): id is string => Boolean(id))
      )
    );

    const fileMap = coverPhotoIds.length
      ? await fileService.listByPhotoIds(coverPhotoIds)
      : new Map<string, File[]>();

    const list = albumList.map((album) => {
      const { selectedCoverPhoto, suggestedCoverPhoto, photoTotal } =
        albumCoverMap.get(album.albumId) ?? {
          selectedCoverPhoto: null,
          suggestedCoverPhoto: null,
          photoTotal: 0,
        };

      const fileStorage = fileStorageList.find((item: any) => item.storageId === selectedCoverPhoto?.storageId);
      const domain = formatHttpUrl(fileStorage?.domain);

      let thumbnail: string | null = null;
      if (selectedCoverPhoto?.photoId) {
        const file = (fileMap.get(selectedCoverPhoto.photoId) ?? []).find((item: any) => item.type === FileTypeEnum.THUMBNAIL);
        thumbnail = file?.key ?? null;
      }

      return {
        ...album,
        isArchived: album.isArchived ?? 0,
        thumbnail: thumbnail ? toMediaUrl(thumbnail, domain) : null,
        thumbHash: selectedCoverPhoto?.thumbHash ?? null,
        photoTotal,
        coverPhotoId: selectedCoverPhoto?.photoId ?? null,
        suggestedCoverPhotoId: suggestedCoverPhoto?.photoId ?? null,
        isManualCover: album.isManualCover === 1
      };
    });

    if (cacheKey) {
      publicAlbumListCache.set(cacheKey, {
        data: list,
        expires: Date.now() + 300 * 1000, // 5 minutes TTL with event-driven mutation invalidation
      });
    }

    return list;
  },

  // Add the current user's photo album.
  async add(params: AlbumAddBo, userId: string): Promise<Album> {

    const clean = (params.name || '').replace(/[\0\r\n\t]/g, '').trim();
    if (!clean) {
      throw new BizError('album.nameRequired');
    }
    if (clean.length > 100) {
      throw new BizError('album.nameTooLong');
    }
    const name = clean;

    const [existsAlbum] = await orm
      .select()
      .from(albumTab)
      .where(and(
        eq(albumTab.userId, userId),
        eq(albumTab.name, name)
      ))
      .limit(1);

    if (existsAlbum) {
      throw new BizError('album.nameExists');
    }

    const now = new Date().toISOString();

    const [album] = await orm.insert(albumTab).values({
      albumId: createId(),
      name,
      userId,
      sort: 0,
      createTime: now,
      updateTime: now,
    }).returning();

    void syncService.bump('album');

    return album;
  },

  // Set or auto-select album cover.
  async setCover(params: AlbumSetCoverBo, userId: string): Promise<void> {
    if (!params.albumId) {
      throw new BizError('album.selectRequired');
    }

    const [album] = await orm
      .select()
      .from(albumTab)
      .where(and(
        eq(albumTab.albumId, params.albumId),
        eq(albumTab.userId, userId)
      ))
      .limit(1);

    if (!album) {
      throw new BizError('album.notFound');
    }

    if (params.autoSelect) {
      const albumPhotos = await orm
        .select({
          photoId: photoTab.photoId,
          width: photoTab.width,
          height: photoTab.height,
          size: photoTab.size,
          thumbHash: photoTab.thumbHash
        })
        .from(albumPhotoTab)
        .innerJoin(photoTab, eq(albumPhotoTab.photoId, photoTab.photoId))
        .where(and(
          eq(albumPhotoTab.albumId, params.albumId),
          eq(photoTab.status, PhotoStatusEnum.NORMAL)
        ));

      const sorted = albumPhotos.slice().sort((a, b) => calculateAlbumCoverScore(b) - calculateAlbumCoverScore(a));
      const best = sorted[0] ?? null;

      await orm
        .update(albumTab)
        .set({
          coverPhotoId: best?.photoId ?? null,
          isManualCover: 0,
          updateTime: new Date().toISOString()
        })
        .where(eq(albumTab.albumId, params.albumId));
      invalidateAlbumFastPathCache();
      void syncService.bump('album');
      return;
    }

    if (params.photoId !== undefined) {
      if (params.photoId) {
        // Strictly verify that the selected photo belongs to THIS specific album
        const [validPhoto] = await orm
          .select({ photoId: photoTab.photoId })
          .from(albumPhotoTab)
          .innerJoin(photoTab, eq(albumPhotoTab.photoId, photoTab.photoId))
          .where(and(
            eq(albumPhotoTab.albumId, params.albumId),
            eq(photoTab.photoId, params.photoId),
            eq(photoTab.userId, userId),
            eq(photoTab.status, PhotoStatusEnum.NORMAL)
          ))
          .limit(1);

        if (!validPhoto) {
          throw new BizError('album.photoNotInAlbum');
        }
      }

      await orm
        .update(albumTab)
        .set({
          coverPhotoId: params.photoId,
          isManualCover: 1,
          updateTime: new Date().toISOString()
        })
        .where(and(
          eq(albumTab.albumId, params.albumId),
          eq(albumTab.userId, userId)
        ));

      invalidateAlbumFastPathCache();
      void syncService.bump('album');
    }
  },

  // Get photo candidates in album sorted by cover score.
  async getCoverCandidates(albumId: string, userId?: string) {
    if (!albumId?.trim()) {
      return [];
    }
    const cleanAlbumId = albumId.trim();

    try {
      // Query target album to verify existence and check archived permissions
      const [targetAlbum] = await readOrm
        .select({
          albumId: albumTab.albumId,
          userId: albumTab.userId,
          isArchived: albumTab.isArchived,
        })
        .from(albumTab)
        .where(eq(albumTab.albumId, cleanAlbumId))
        .limit(1);

      if (!targetAlbum) {
        return [];
      }

      // Security: Archived albums are private and cannot be inspected by unauthenticated visitors or non-owners
      if (targetAlbum.isArchived === 1) {
        if (!userId || targetAlbum.userId !== userId) {
          return [];
        }
      }

      const wherePhotoList = [
        eq(albumPhotoTab.albumId, cleanAlbumId),
        eq(photoTab.status, PhotoStatusEnum.NORMAL)
      ];
      if (userId) {
        wherePhotoList.push(eq(photoTab.userId, userId));
      }

      // If target album is active, exclude photos belonging to any archived album
      if (targetAlbum.isArchived === 0) {
        const archivedIds = await getArchivedAlbumIds();
        if (archivedIds.length > 0) {
          wherePhotoList.push(
            sql`NOT EXISTS (
              SELECT 1 FROM ${albumPhotoTab} ap_archived
              WHERE ap_archived.photo_id = ${photoTab.photoId}
              AND ap_archived.album_id IN (${sql.join(archivedIds.map((id) => sql`${id}`), sql`, `)})
            )`
          );
        }
      }

      const albumPhotos = await readOrm
        .select({
          photoId: photoTab.photoId,
          name: photoTab.name,
          width: photoTab.width,
          height: photoTab.height,
          size: photoTab.size,
          thumbHash: photoTab.thumbHash,
          storageId: photoTab.storageId
        })
        .from(albumPhotoTab)
        .innerJoin(photoTab, eq(albumPhotoTab.photoId, photoTab.photoId))
        .where(and(...wherePhotoList))
        .limit(500);

      const photoIds = albumPhotos.map((p) => p.photoId);
      const fileStorageList = await storageService.list();
      const fileMap = photoIds.length
        ? await fileService.listByPhotoIds(photoIds)
        : new Map<string, File[]>();

      const scored = albumPhotos.map((photo) => {
        const score = calculateAlbumCoverScore(photo);
        const fileStorage = fileStorageList.list.find((item: any) => item.storageId === photo.storageId);
        const domain = formatHttpUrl(fileStorage?.domain);
        const thumbnailFile = (fileMap.get(photo.photoId) ?? []).find((item: any) => item.type === FileTypeEnum.THUMBNAIL);
        const previewFile = (fileMap.get(photo.photoId) ?? []).find((item: any) => item.type === FileTypeEnum.PREVIEW);

        return {
          ...photo,
          score,
          thumbnail: thumbnailFile?.key ? toMediaUrl(thumbnailFile.key, domain) : null,
          preview: previewFile?.key ? toMediaUrl(previewFile.key, domain) : null,
        };
      }).sort((a, b) => b.score - a.score);

      return scored;
    } catch (err) {
      console.warn('[ALBUM] Error querying cover candidates:', err);
      return [];
    }
  },

  // Add photo associations to albums, ensuring photos are not duplicated by photoId.
  async addPhoto(params: AlbumAddPhotoBo, userId: string): Promise<AlbumAddPhotoResultVo> {
    if (!params.photoIds?.length) {
      throw new BizError('photo.selectRequired');
    }

    if (params.photoIds.length > 500) {
      throw new BizError('photo.batchLimitExceeded');
    }

    if (!params.albumIds?.length) {
      throw new BizError('album.selectRequired');
    }

    // Verify candidate photos belong to the requesting user (IDOR prevention)
    const CHUNK_SIZE = 100;
    const candidatePhotos: { photoId: string }[] = [];
    for (let i = 0; i < params.photoIds.length; i += CHUNK_SIZE) {
      const chunk = params.photoIds.slice(i, i + CHUNK_SIZE);
      const chunkPhotos = await orm
        .select({ photoId: photoTab.photoId })
        .from(photoTab)
        .where(and(
          eq(photoTab.userId, userId),
          inArray(photoTab.photoId, chunk)
        ));
      candidatePhotos.push(...chunkPhotos);
    }

    if (!candidatePhotos.length) {
      return { addedCount: 0, alreadyInAlbumCount: 0 };
    }

    // Verify target albums belong to the requesting user (IDOR prevention)
    const targetAlbums = await orm
      .select({ albumId: albumTab.albumId })
      .from(albumTab)
      .where(and(
        inArray(albumTab.albumId, params.albumIds),
        eq(albumTab.userId, userId)
      ));

    const verifiedAlbumIds = targetAlbums.map((a) => a.albumId);
    if (!verifiedAlbumIds.length) {
      return { addedCount: 0, alreadyInAlbumCount: 0 };
    }

    let totalAdded = 0;
    let totalAlready = 0;

    for (const albumId of verifiedAlbumIds) {
      // Query all existing photo IDs in this album to prevent duplicate associations
      const existingRows = await orm
        .select({
          photoId: albumPhotoTab.photoId,
        })
        .from(albumPhotoTab)
        .where(eq(albumPhotoTab.albumId, albumId));

      const existingPhotoIds = new Set(existingRows.map((r: any) => r.photoId));

      // Filter candidate photos that are NOT already associated with this album
      const newPhotosToAdd = candidatePhotos.filter((cp: any) => !existingPhotoIds.has(cp.photoId));
      totalAlready += candidatePhotos.length - newPhotosToAdd.length;

      if (newPhotosToAdd.length) {
        const rows = newPhotosToAdd.map((cp: any) => ({
          id: createId(),
          photoId: cp.photoId,
          albumId,
        }));
        // Chunk batch insertion to at most 100 records per query to prevent SQL parameter limits
        const CHUNK_SIZE = 100;
        for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
          const chunk = rows.slice(i, i + CHUNK_SIZE);
          await orm.insert(albumPhotoTab).values(chunk);
        }
        totalAdded += newPhotosToAdd.length;
      }
    }

    void syncService.bump('all');
    return { addedCount: totalAdded, alreadyInAlbumCount: totalAlready };
  },

  // Remove photo associations.
  async removePhoto(params: AlbumRemovePhotoBo, userId: string): Promise<void> {

    if (!params.albumId) {
      throw new BizError('album.selectRequired');
    }

    if (!params.photoIds?.length) {
      throw new BizError('photo.selectRequired');
    }

    if (params.photoIds.length > 500) {
      throw new BizError('photo.batchLimitExceeded');
    }

    const [album] = await orm
      .select({
        albumId: albumTab.albumId,
        coverPhotoId: albumTab.coverPhotoId,
      })
      .from(albumTab)
      .where(and(
        eq(albumTab.albumId, params.albumId),
        eq(albumTab.userId, userId)
      ))
      .limit(1);

    if (!album) {
      return;
    }

    // Chunk batch deletion to at most 100 records per query to prevent SQL parameter limits
    const CHUNK_SIZE = 100;
    for (let i = 0; i < params.photoIds.length; i += CHUNK_SIZE) {
      const chunk = params.photoIds.slice(i, i + CHUNK_SIZE);
      await orm.delete(albumPhotoTab)
        .where(and(
          eq(albumPhotoTab.albumId, params.albumId),
          inArray(albumPhotoTab.photoId, chunk)
        ));
    }

    // Security: If current cover photo was removed from album, reset coverPhotoId
    if (album.coverPhotoId && params.photoIds.includes(album.coverPhotoId)) {
      await orm.update(albumTab)
        .set({
          coverPhotoId: null,
          isManualCover: 0,
          updateTime: new Date().toISOString(),
        })
        .where(eq(albumTab.albumId, params.albumId));
    }

    invalidateAlbumFastPathCache();
    void syncService.bump('all');
  },

  // Modify album name.
  async setName(params: AlbumSetNameBo, userId: string): Promise<void> {
    const clean = (params.name || '').replace(/[\0\r\n\t]/g, '').trim();

    if (!clean) {
      throw new BizError('album.nameRequired');
    }
    if (clean.length > 100) {
      throw new BizError('album.nameTooLong');
    }
    const name = clean;

    const [existsAlbum] = await orm
      .select()
      .from(albumTab)
      .where(and(
        eq(albumTab.albumId, params.albumId),
        eq(albumTab.userId, userId)
      ))
      .limit(1);

    if (!existsAlbum) {
      throw new BizError('album.notFound');
    }

    const [duplicateAlbum] = await orm
      .select()
      .from(albumTab)
      .where(and(
        eq(albumTab.userId, userId),
        eq(albumTab.name, name),
        ne(albumTab.albumId, params.albumId)
      ))
      .limit(1);

    if (duplicateAlbum) {
      throw new BizError('album.nameExists');
    }

    await orm.update(albumTab)
      .set({
        name,
        updateTime: new Date().toISOString()
      })
      .where(and(
        eq(albumTab.albumId, params.albumId),
        eq(albumTab.userId, userId)
      ));

    invalidateAlbumFastPathCache();
    void syncService.bump('album');
  },

  // Reorder albums according to admin's custom grid arrangement.
  async reorder(params: AlbumReorderBo, userId: string): Promise<void> {
    if (!Array.isArray(params.albumIds) || params.albumIds.length === 0) {
      throw new BizError('album.selectRequired');
    }

    // Security: Cap maximum albums in a single reorder request to 500 to prevent DoS / connection pool exhaustion
    if (params.albumIds.length > 500) {
      throw new BizError('param.invalid');
    }

    const uniqueAlbumIds = Array.from(new Set(params.albumIds));
    const now = new Date().toISOString();

    // Security: Chunk queries in batches of 25 to prevent connection pool exhaustion on Neon PostgreSQL
    const CHUNK_SIZE = 25;
    for (let i = 0; i < uniqueAlbumIds.length; i += CHUNK_SIZE) {
      const chunk = uniqueAlbumIds.slice(i, i + CHUNK_SIZE);
      await Promise.all(
        chunk.map((albumId, idx) =>
          orm.update(albumTab)
            .set({
              sort: i + idx,
              updateTime: now,
            })
            .where(and(
              eq(albumTab.albumId, albumId),
              eq(albumTab.userId, userId)
            ))
        )
      );
    }

    invalidateAlbumFastPathCache();
    void syncService.bump('album');
  },

  // Archive a photo album so it is hidden from the gallery and active albums.
  async archive(params: AlbumArchiveBo, userId: string): Promise<void> {
    await orm.update(albumTab)
      .set({
        isArchived: 1,
        updateTime: new Date().toISOString()
      })
      .where(and(
        eq(albumTab.albumId, params.albumId),
        eq(albumTab.userId, userId)
      ));

    invalidateAlbumFastPathCache();
    void syncService.bump('all');
  },

  // Unarchive a photo album so it is restored to active albums and gallery.
  async unarchive(params: AlbumArchiveBo, userId: string): Promise<void> {
    await orm.update(albumTab)
      .set({
        isArchived: 0,
        updateTime: new Date().toISOString()
      })
      .where(and(
        eq(albumTab.albumId, params.albumId),
        eq(albumTab.userId, userId)
      ));

    invalidateAlbumFastPathCache();
    void syncService.bump('all');
  },

  // Toggle photo pin status in a specific album (Max 3 pinned photos per album).
  async togglePinPhoto(params: AlbumTogglePinPhotoBo, userId: string): Promise<{ isPinned: boolean }> {
    if (!params.albumId) {
      throw new BizError('album.selectRequired');
    }
    if (!params.photoId) {
      throw new BizError('photo.selectRequired');
    }

    // Verify album ownership (IDOR prevention)
    const [album] = await orm
      .select({ albumId: albumTab.albumId })
      .from(albumTab)
      .where(and(
        eq(albumTab.albumId, params.albumId),
        eq(albumTab.userId, userId)
      ))
      .limit(1);

    if (!album) {
      throw new BizError('album.notFound');
    }

    const [albumPhoto] = await orm
      .select({
        id: albumPhotoTab.id,
        isPinned: albumPhotoTab.isPinned,
      })
      .from(albumPhotoTab)
      .where(and(
        eq(albumPhotoTab.albumId, params.albumId),
        eq(albumPhotoTab.photoId, params.photoId)
      ))
      .limit(1);

    if (!albumPhoto) {
      throw new BizError('photo.notFound');
    }

    const nextPinned = albumPhoto.isPinned === 1 ? 0 : 1;

    if (nextPinned === 1) {
      // Validate that the album currently has less than 3 pinned active, visible photos
      const [pinnedCountRow] = await orm
        .select({ total: count() })
        .from(albumPhotoTab)
        .innerJoin(photoTab, eq(albumPhotoTab.photoId, photoTab.photoId))
        .where(and(
          eq(albumPhotoTab.albumId, params.albumId),
          eq(albumPhotoTab.isPinned, 1),
          eq(photoTab.status, PhotoStatusEnum.NORMAL),
          ne(photoTab.visibility, PhotoVisibilityEnum.ARCHIVED),
          ne(photoTab.visibility, PhotoVisibilityEnum.GALLERY_ONLY)
        ));

      const pinnedTotal = Number(pinnedCountRow?.total ?? 0);
      if (pinnedTotal >= 3) {
        throw new BizError('A maximum of 3 photos can be pinned in an album.');
      }
    }

    await orm.update(albumPhotoTab)
      .set({
        isPinned: nextPinned,
        pinnedAt: nextPinned === 1 ? new Date().toISOString() : null,
      })
      .where(eq(albumPhotoTab.id, albumPhoto.id));

    void syncService.bump('album');

    return { isPinned: nextPinned === 1 };
  },

  // Delete album.
  async delete(params: AlbumDeleteBo, userId: string): Promise<void> {
    // Verify album ownership before deletion (IDOR prevention)
    const [album] = await orm
      .select({ albumId: albumTab.albumId })
      .from(albumTab)
      .where(and(
        eq(albumTab.albumId, params.albumId),
        eq(albumTab.userId, userId)
      ))
      .limit(1);

    if (!album) {
      return;
    }

    await orm.delete(albumPhotoTab)
      .where(eq(albumPhotoTab.albumId, params.albumId));

    await orm.delete(albumTab)
      .where(and(
        eq(albumTab.albumId, params.albumId),
        eq(albumTab.userId, userId)
      ));

    invalidateAlbumFastPathCache();
    void syncService.bump('all');
  },

  // Delete all albums by user ID.
  async deleteByUserId(userId: string): Promise<void> {

    const albumList = await orm
      .select({
        albumId: albumTab.albumId
      })
      .from(albumTab)
      .where(eq(albumTab.userId, userId));

    const albumIds = albumList.map((album: any) => album.albumId);

    for (let index = 0; index < albumIds.length; index += 95) {

      const deleteAlbumIds = albumIds.slice(index, index + 95);
      await orm.delete(albumPhotoTab)
        .where(inArray(albumPhotoTab.albumId, deleteAlbumIds));
    }

    await orm.delete(albumTab)
      .where(eq(albumTab.userId, userId));

    invalidateAlbumFastPathCache();
  },

  // Virtual trash album.
  async trash(userId: string): Promise<AlbumVo> {
    const fileStorageList = await storageService.list();
    const photoList = await readOrm
      .select()
      .from(photoTab)
      .where(and(
        eq(photoTab.userId, userId),
        eq(photoTab.status, PhotoStatusEnum.DELETE)
      ))
      .orderBy(desc(photoTab.recycleTime))
    const coverPhoto = photoList[0];
    const fileStorage = fileStorageList.list.find((item: any) => item.storageId === coverPhoto?.storageId);
    const domain = formatHttpUrl(fileStorage?.domain);

    const fileMap = coverPhoto
      ? await fileService.listByPhotoIds([coverPhoto.photoId])
      : new Map<string, File[]>();

    const thumbnail = coverPhoto
      ? (fileMap.get(coverPhoto.photoId) ?? []).find((file: any) => file.type === FileTypeEnum.THUMBNAIL)?.key ?? null
      : null;

    const now = new Date().toISOString();

    return {
      albumId: 'trash',
      name: 'trash.title',
      description: '',
      sort: 0,
      createTime: now,
      updateTime: now,
      userId,
      thumbnail: thumbnail ? toMediaUrl(thumbnail, domain) : null,
      thumbHash: coverPhoto?.thumbHash ?? null,
      photoTotal: photoList.length,
      coverPhotoId: coverPhoto?.photoId ?? null,
      suggestedCoverPhotoId: coverPhoto?.photoId ?? null,
      isManualCover: false,
      isArchived: 0
    };
  },

  // Return album map for a list of photoIds: Map<photoId, { albumId: string; name: string }[]>
  async listAlbumMapByPhotoIds(photoIds: string[]): Promise<Map<string, { albumId: string; name: string }[]>> {
    const map = new Map<string, { albumId: string; name: string }[]>();
    if (!photoIds || !photoIds.length) return map;

    const CHUNK_SIZE = 100;
    for (let i = 0; i < photoIds.length; i += CHUNK_SIZE) {
      const chunk = photoIds.slice(i, i + CHUNK_SIZE);
      const rows = await readOrm
        .select({
          photoId: albumPhotoTab.photoId,
          albumId: albumTab.albumId,
          name: albumTab.name,
        })
        .from(albumPhotoTab)
        .innerJoin(albumTab, eq(albumPhotoTab.albumId, albumTab.albumId))
        .where(inArray(albumPhotoTab.photoId, chunk));

      for (const row of rows) {
        const existing = map.get(row.photoId) ?? [];
        existing.push({ albumId: row.albumId, name: row.name });
        map.set(row.photoId, existing);
      }
    }

    return map;
  }
}

export { albumService, invalidateAlbumFastPathCache };


