/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars */
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { neon } from '@neondatabase/serverless';
import { orm, readOrm } from '@/server/infra/db';
import { photoReactionTab } from '@/server/entity/reaction';
import { photoTab } from '@/server/entity/photo';
import { albumTab } from '@/server/entity/album';
import { albumPhotoTab } from '@/server/entity/album-photo';
import { fileTab } from '@/server/entity/file';
import { commentTab } from '@/server/entity/comment';
import { photoViewTab } from '@/server/entity/insights';
import { storageTab } from '@/server/entity/storage';
import { PhotoStatusEnum, PhotoVisibilityEnum } from '@/server/enums/photo-enum';
import { FileTypeEnum } from '@/server/enums/file-enum';
import { buildPreviewKey, buildThumbnailKey } from '@/server/lib/photo-path';
import { toMediaUrl, toProxyMediaUrl } from '@/lib/url';
import { type PhotoReactionAddBo, type ReactionType } from '@/server/entity/bo/reaction';
import { type PhotoReactionsVo, type ReactionTotalsVo, type UserReactionsVo } from '@/server/entity/vo/reaction';
import { type InsightsTopReactionPhotoVo } from '@/server/entity/vo/insights';
import { cache } from '@/server/infra/cache';
import BizError from '@/server/error/biz-error';
import { getArchivedAlbumIds } from '@/server/service/album-service';
import { storageService } from '@/server/service/storage-service';

// This module handles visitor micro-reactions (Love, Fire, Camera, Place) and public claps/likes per photo.

const VALID_REACTION_TYPES: ReactionType[] = ['love', 'fire', 'camera', 'place', 'clap'];

const reactionService = {
  // Query aggregated reaction totals and visitor personal reaction state for a photo.
  // When useMaster is true, queries primary connection directly to eliminate read-after-write replication lag.
  async getPhotoReactions(photoId: string, visitorId?: string, useMaster = false): Promise<PhotoReactionsVo> {
    const cleanPhotoId = photoId?.trim();
    if (!cleanPhotoId) {
      return {
        photoId: '',
        totals: { love: 0, fire: 0, camera: 0, place: 0, clap: 0 },
        userReactions: { love: false, fire: false, camera: false, place: false, clap: 0 },
      };
    }

    const dbClient = useMaster ? orm : readOrm;

    try {
      // Security: verify photo exists, is active and not archived
      const [photo] = await dbClient
        .select({
          photoId: photoTab.photoId,
          visibility: photoTab.visibility,
        })
        .from(photoTab)
        .where(and(eq(photoTab.photoId, cleanPhotoId), eq(photoTab.status, PhotoStatusEnum.NORMAL)))
        .limit(1);

      if (!photo || photo.visibility === PhotoVisibilityEnum.ARCHIVED) {
        return {
          photoId: cleanPhotoId,
          totals: { love: 0, fire: 0, camera: 0, place: 0, clap: 0 },
          userReactions: { love: false, fire: false, camera: false, place: false, clap: 0 },
        };
      }

      const [archivedAlbumRel] = await dbClient
        .select({ id: albumPhotoTab.id })
        .from(albumPhotoTab)
        .innerJoin(albumTab, eq(albumTab.albumId, albumPhotoTab.albumId))
        .where(and(eq(albumPhotoTab.photoId, cleanPhotoId), eq(albumTab.isArchived, 1)))
        .limit(1);

      if (archivedAlbumRel) {
        return {
          photoId: cleanPhotoId,
          totals: { love: 0, fire: 0, camera: 0, place: 0, clap: 0 },
          userReactions: { love: false, fire: false, camera: false, place: false, clap: 0 },
        };
      }

      // Reject reactions view on ALBUM_ONLY photos unless belonging to at least one active non-archived album
      if (photo.visibility === PhotoVisibilityEnum.ALBUM_ONLY) {
        const [activeAlbumRel] = await dbClient
          .select({ id: albumPhotoTab.id })
          .from(albumPhotoTab)
          .innerJoin(albumTab, eq(albumTab.albumId, albumPhotoTab.albumId))
          .where(and(eq(albumPhotoTab.photoId, cleanPhotoId), eq(albumTab.isArchived, 0)))
          .limit(1);

        if (!activeAlbumRel) {
          return {
            photoId: cleanPhotoId,
            totals: { love: 0, fire: 0, camera: 0, place: 0, clap: 0 },
            userReactions: { love: false, fire: false, camera: false, place: false, clap: 0 },
          };
        }
      }

      const cleanVisitorId = visitorId?.trim() || '';

      // Parallel fetch of aggregated totals and visitor's personal reactions
      const [totalRows, userRows] = await Promise.all([
        dbClient
          .select({
            reactionType: photoReactionTab.reactionType,
            total: sql<number>`COALESCE(SUM(${photoReactionTab.count}), 0)::int`,
          })
          .from(photoReactionTab)
          .where(eq(photoReactionTab.photoId, cleanPhotoId))
          .groupBy(photoReactionTab.reactionType),

        cleanVisitorId
          ? dbClient
              .select({
                reactionType: photoReactionTab.reactionType,
                count: photoReactionTab.count,
              })
              .from(photoReactionTab)
              .where(
                and(
                  eq(photoReactionTab.photoId, cleanPhotoId),
                  eq(photoReactionTab.visitorId, cleanVisitorId)
                )
              )
          : Promise.resolve([]),
      ]);

      const totals: ReactionTotalsVo = { love: 0, fire: 0, camera: 0, place: 0, clap: 0 };
      totalRows.forEach((row) => {
        if (row.reactionType in totals) {
          totals[row.reactionType as keyof ReactionTotalsVo] = Number(row.total || 0);
        }
      });

      // 2. Map visitor's personal reactions
      const userReactions: UserReactionsVo = {
        love: false,
        fire: false,
        camera: false,
        place: false,
        clap: 0,
      };

      userRows.forEach((row) => {
        const type = row.reactionType as ReactionType;
        if (type === 'clap') {
          userReactions.clap = row.count > 0 ? 1 : 0;
        } else if (type in userReactions) {
          userReactions[type as 'love' | 'fire' | 'camera' | 'place'] = row.count > 0;
        }
      });

      return {
        photoId: cleanPhotoId,
        totals,
        userReactions,
      };
    } catch (err) {
      console.warn('[REACTION] Failed to load photo reactions:', cleanPhotoId, err);
      return {
        photoId: cleanPhotoId,
        totals: { love: 0, fire: 0, camera: 0, place: 0, clap: 0 },
        userReactions: { love: false, fire: false, camera: false, place: false, clap: 0 },
      };
    }
  },

  // Record or toggle a visitor's reaction to a photo (enforcing 1 mutually exclusive emoji and 1 like).
  async addPhotoReaction(params: PhotoReactionAddBo): Promise<PhotoReactionsVo> {
    const photoId = params.photoId?.trim();
    const visitorId = params.visitorId?.trim();
    const reactionType = params.reactionType;

    if (!photoId) {
      throw new BizError('photo.notFound');
    }
    if (!visitorId) {
      throw new BizError('user.visitorIdRequired');
    }
    if (!VALID_REACTION_TYPES.includes(reactionType)) {
      throw new BizError('common.paramError');
    }

    // Anti-Spam & Anti-Oscillation: Enforce 2-second debounce cooldown per visitor + photo
    const debounceKey = `reaction_debounce:${visitorId}:${photoId}`;
    const isDebounced = await cache.get<boolean>(debounceKey);
    if (isDebounced) {
      // Return current reaction state without redundant DB queries, mutations, or SSE broadcasts
      return this.getPhotoReactions(photoId, visitorId, true);
    }
    await cache.set(debounceKey, true, { ttl: 2 }).catch(() => {});

    // Verify photo exists and is active before mutating reactions
    const [photo] = await orm
      .select({
        photoId: photoTab.photoId,
        visibility: photoTab.visibility,
      })
      .from(photoTab)
      .where(and(eq(photoTab.photoId, photoId), eq(photoTab.status, PhotoStatusEnum.NORMAL)))
      .limit(1);

    if (!photo || photo.visibility === PhotoVisibilityEnum.ARCHIVED) {
      throw new BizError('photo.notFound');
    }

    const [archivedAlbumRel] = await orm
      .select({ id: albumPhotoTab.id })
      .from(albumPhotoTab)
      .innerJoin(albumTab, eq(albumTab.albumId, albumPhotoTab.albumId))
      .where(and(eq(albumPhotoTab.photoId, photoId), eq(albumTab.isArchived, 1)))
      .limit(1);

    if (archivedAlbumRel) {
      throw new BizError('photo.notFound');
    }

    // Require ALBUM_ONLY photos to belong to at least one active non-archived album
    if (photo.visibility === PhotoVisibilityEnum.ALBUM_ONLY) {
      const [activeAlbumRel] = await orm
        .select({ id: albumPhotoTab.id })
        .from(albumPhotoTab)
        .innerJoin(albumTab, eq(albumTab.albumId, albumPhotoTab.albumId))
        .where(and(eq(albumPhotoTab.photoId, photoId), eq(albumTab.isArchived, 0)))
        .limit(1);

      if (!activeAlbumRel) {
        throw new BizError('photo.notFound');
      }
    }

    // Mutually Exclusive Unified Reaction: A visitor can choose 1 reaction per photo (Love, Fire, Like)
    const existingReactions = await orm
      .select()
      .from(photoReactionTab)
      .where(
        and(
          eq(photoReactionTab.photoId, photoId),
          eq(photoReactionTab.visitorId, visitorId),
          inArray(photoReactionTab.reactionType, VALID_REACTION_TYPES)
        )
      );

    const sameExisting = existingReactions.find((r) => r.reactionType === reactionType);

    if (sameExisting) {
      // User clicked the currently active reaction -> Toggle OFF
      await orm.delete(photoReactionTab).where(eq(photoReactionTab.id, sameExisting.id));
    } else {
      // User selected a new/different reaction -> Remove previous reaction first
      if (existingReactions.length > 0) {
        const idsToDelete = existingReactions.map((r) => r.id);
        await orm.delete(photoReactionTab).where(inArray(photoReactionTab.id, idsToDelete));
      }

      // Insert new reaction
      await orm.insert(photoReactionTab).values({
        id: crypto.randomUUID(),
        photoId,
        visitorId,
        reactionType,
        count: 1,
      });
    }

    // Return the fresh aggregated reactions state using master client to avoid replication lag
    const freshState = await this.getPhotoReactions(photoId, visitorId, true);

    // Persist live reaction update into distributed cache so other serverless instances receive it
    await cache.set(`reaction_event:${photoId}`, {
      photoId,
      totals: freshState.totals,
      ts: Date.now(),
    }, { ttl: 86400 }).catch(() => {});

    return freshState;
  },

  // Query photos that have received reactions, sorted by total reactions descending (Admin).
  async getTopReactionPhotos(limit = 20): Promise<InsightsTopReactionPhotoVo[]> {
    const safeLimit = Math.min(Math.max(1, limit), 500);
    try {
      // 1. Group reactions by photoId and aggregate totals per reaction type
      const reactionAggRows = await readOrm
        .select({
          photoId: photoReactionTab.photoId,
          totalReactions: sql<number>`COALESCE(SUM(${photoReactionTab.count}), 0)::int`,
          love: sql<number>`COALESCE(SUM(CASE WHEN ${photoReactionTab.reactionType} = 'love' THEN ${photoReactionTab.count} ELSE 0 END), 0)::int`,
          fire: sql<number>`COALESCE(SUM(CASE WHEN ${photoReactionTab.reactionType} = 'fire' THEN ${photoReactionTab.count} ELSE 0 END), 0)::int`,
          camera: sql<number>`COALESCE(SUM(CASE WHEN ${photoReactionTab.reactionType} = 'camera' THEN ${photoReactionTab.count} ELSE 0 END), 0)::int`,
          place: sql<number>`COALESCE(SUM(CASE WHEN ${photoReactionTab.reactionType} = 'place' THEN ${photoReactionTab.count} ELSE 0 END), 0)::int`,
          clap: sql<number>`COALESCE(SUM(CASE WHEN ${photoReactionTab.reactionType} = 'clap' THEN ${photoReactionTab.count} ELSE 0 END), 0)::int`,
        })
        .from(photoReactionTab)
        .groupBy(photoReactionTab.photoId)
        .orderBy(desc(sql`COALESCE(SUM(${photoReactionTab.count}), 0)`))
        .limit(safeLimit);

      if (reactionAggRows.length === 0) {
        return [];
      }

      const photoIds = reactionAggRows.map((r) => r.photoId);

      // 2. Fetch photo metadata, files, views, comments, and storage in parallel
      const [photos, fileRows, viewRows, commentRows, fileStorageList] = await Promise.all([
        readOrm
          .select({
            photoId: photoTab.photoId,
            name: photoTab.name,
            type: photoTab.type,
            checksum: photoTab.checksum,
            width: photoTab.width,
            height: photoTab.height,
            storageId: photoTab.storageId,
          })
          .from(photoTab)
          .where(and(inArray(photoTab.photoId, photoIds), eq(photoTab.status, PhotoStatusEnum.NORMAL))),

        readOrm
          .select({
            photoId: fileTab.photoId,
            type: fileTab.type,
            key: fileTab.key,
          })
          .from(fileTab)
          .where(inArray(fileTab.photoId, photoIds)),

        readOrm
          .select({
            photoId: photoViewTab.photoId,
            views: sql<number>`COUNT(*)::int`,
          })
          .from(photoViewTab)
          .where(and(inArray(photoViewTab.photoId, photoIds), eq(photoViewTab.type, 'view')))
          .groupBy(photoViewTab.photoId),

        readOrm
          .select({
            photoId: commentTab.photoId,
            comments: sql<number>`COUNT(*)::int`,
          })
          .from(commentTab)
          .where(inArray(commentTab.photoId, photoIds))
          .groupBy(commentTab.photoId),

        storageService.getStorageList(),
      ]);

      const photoMap = new Map<string, typeof photos[0]>();
      for (const p of photos) {
        photoMap.set(p.photoId, p);
      }

      const storageMap = new Map<string, string | null>();
      for (const s of fileStorageList) {
        storageMap.set(s.storageId, s.domain);
      }

      const fileMap = new Map<string, { thumbnailKey?: string; previewKey?: string; originalKey?: string }>();
      for (const f of fileRows) {
        const cur = fileMap.get(f.photoId) || {};
        if (f.type === FileTypeEnum.THUMBNAIL) cur.thumbnailKey = f.key;
        if (f.type === FileTypeEnum.PREVIEW) cur.previewKey = f.key;
        if (f.type === FileTypeEnum.ORIGINAL) cur.originalKey = f.key;
        fileMap.set(f.photoId, cur);
      }

      const viewMap = new Map<string, number>();
      for (const v of viewRows) {
        viewMap.set(v.photoId, Number(v.views || 0));
      }

      const commentMap = new Map<string, number>();
      for (const c of commentRows) {
        commentMap.set(c.photoId, Number(c.comments || 0));
      }

      // 6. Build structured return array preserving sorted order
      const resultList: InsightsTopReactionPhotoVo[] = [];
      for (const agg of reactionAggRows) {
        const photo = photoMap.get(agg.photoId);
        if (!photo) continue; // Skip deleted photos

        const domain = photo.storageId ? storageMap.get(photo.storageId) : null;
        const checksum = photo.checksum || '';
        const files = fileMap.get(photo.photoId);
        const thumbnailKey = files?.thumbnailKey || (checksum ? buildThumbnailKey(checksum, photo.photoId) : '');
        const previewKey = files?.previewKey || (checksum ? buildPreviewKey(checksum, photo.photoId) : '');
        const originalKey = files?.originalKey;
        const key = originalKey
          ? (domain ? toMediaUrl(originalKey, domain) : toProxyMediaUrl(originalKey))
          : null;

        resultList.push({
          photoId: photo.photoId,
          name: photo.name,
          type: photo.type ?? null,
          key,
          thumbnail: toMediaUrl(thumbnailKey, domain),
          preview: toMediaUrl(previewKey, domain),
          width: photo.width,
          height: photo.height,
          totalReactions: Number(agg.totalReactions || 0),
          reactions: {
            love: Number(agg.love || 0),
            fire: Number(agg.fire || 0),
            camera: Number(agg.camera || 0),
            place: Number(agg.place || 0),
            clap: Number(agg.clap || 0),
          },
          viewCount: viewMap.get(photo.photoId) || 0,
          commentCount: commentMap.get(photo.photoId) || 0,
        });
      }

      return resultList;
    } catch (err) {
      console.error('[REACTION] Error fetching top reaction photos:', err);
      return [];
    }
  },

  // Reset all reactions for a specific photo (Admin only).
  async resetPhotoReactions(photoId: string): Promise<{ success: boolean }> {
    const cleanPhotoId = photoId?.trim();
    if (!cleanPhotoId) {
      throw new BizError('photo.notFound');
    }
    try {
      await orm.delete(photoReactionTab).where(eq(photoReactionTab.photoId, cleanPhotoId));

      return { success: true };
    } catch (err) {
      console.error('[REACTION] Error resetting reactions for photo:', cleanPhotoId, err);
      throw err;
    }
  },

  // Reset all reactions across the entire gallery (Admin only).
  async resetAllReactions(): Promise<{ success: boolean }> {
    try {
      if (process.env.DATABASE_URL) {
        const rawSql = neon(process.env.DATABASE_URL);
        await rawSql`TRUNCATE TABLE "photo_reaction" CASCADE;`;
        return { success: true };
      }
    } catch (err: any) {
      if (String(err?.message || err).includes('does not exist')) {
        return { success: true };
      }
      console.warn('[REACTION] TRUNCATE CASCADE failed, falling back to DELETE:', err);
    }

    try {
      await orm.delete(photoReactionTab);
      return { success: true };
    } catch (err: any) {
      if (String(err?.message || err).includes('does not exist')) {
        return { success: true };
      }
      console.error('[REACTION] Error resetting all gallery reactions:', err);
      throw err;
    }
  },

  // Batch delete reactions associated with specific photo IDs (called on photo deletion).
  async deleteByPhotoIds(photoIds: string[]): Promise<void> {
    if (!photoIds || photoIds.length === 0) {
      return;
    }

    const cleanIds = Array.from(new Set(photoIds.map((id) => id?.trim()).filter(Boolean)));
    if (!cleanIds.length) return;

    const CHUNK_SIZE = 100;
    for (let i = 0; i < cleanIds.length; i += CHUNK_SIZE) {
      const chunk = cleanIds.slice(i, i + CHUNK_SIZE);
      await orm.delete(photoReactionTab).where(inArray(photoReactionTab.photoId, chunk)).catch(() => {});
    }
  },
};

export { reactionService };

