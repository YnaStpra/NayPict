import { Hono, Context } from 'hono';
import result from '@/server/model/result';
import { getUserId } from '@/server/security/context';
import { getClientIp } from '@/server/lib/ip';
import { logSecurityAudit } from '@/server/lib/audit';
import { albumService } from '@/server/service/album-service';
import { sudoService } from '@/server/service/sudo-service';
import {
  albumAddPhotoRequestSchema,
  albumAddRequestSchema,
  albumIdRequestSchema,
  albumRemovePhotoRequestSchema,
  albumReorderRequestSchema,
  albumSetCoverRequestSchema,
  albumSetNameRequestSchema,
  albumTogglePinPhotoRequestSchema,
  parseValidatedJson,
} from '@/server/lib/request-validation';
import {
  type AlbumAddBo,
  type AlbumAddPhotoBo,
  type AlbumArchiveBo,
  type AlbumDeleteBo,
  type AlbumRemovePhotoBo,
  type AlbumReorderBo,
  type AlbumSetCoverBo,
  type AlbumSetNameBo,
  type AlbumTogglePinPhotoBo,
} from '@/server/entity/bo/album';
import type { HonoEnv } from '../hono/type';

// This module registers album-related interfaces.

export function registerAlbumApi(app: Hono<HonoEnv>) {
  // Query the photo album list (supports GET for edge caching and POST for backward compatibility).
  const handleAlbumList = async (c: Context) => {
    const userId = getUserId();
    let isArchived = 0;
    // Security: Unauthenticated guests can only query active public albums (isArchived = 0)
    if (userId) {
      const queryVal = c.req.query('isArchived');
      if (queryVal !== undefined) {
        isArchived = Number(queryVal) || 0;
      } else {
        try {
          const body = await c.req.json<{ isArchived?: number }>().catch(() => null);
          if (body && typeof body.isArchived === 'number') {
            isArchived = body.isArchived;
          }
        } catch {}
      }
    }

    if (userId || isArchived === 1) {
      c.header('Cache-Control', 'no-store, private');
    } else {
      c.header('Cache-Control', 'public, max-age=30, s-maxage=60, stale-while-revalidate=86400, stale-if-error=604800');
      c.header('CDN-Cache-Control', 'public, s-maxage=60, stale-while-revalidate=86400');
      c.header('Vary', 'Accept-Encoding, Cookie');
    }
    const data = await albumService.list(userId || undefined, isArchived);
    return c.json(result.ok(data));
  };

  app.get('/album/list', handleAlbumList);
  app.post('/album/list', handleAlbumList);

  // Query the virtual trash album.
  app.post('/album/trash', async (c: Context) => {
    const album = await albumService.trash(getUserId());
    return c.json(result.ok(album));
  });

  // Add photo album.
  app.post('/album/add', async (c: Context) => {
    const body = await parseValidatedJson(c, albumAddRequestSchema, 16 * 1024) as AlbumAddBo;
    const album = await albumService.add(body, getUserId());
    return c.json(result.ok(album));
  });

  // Set or auto-select album cover.
  app.post('/album/setCover', async (c: Context) => {
    const body = await parseValidatedJson(c, albumSetCoverRequestSchema, 16 * 1024) as AlbumSetCoverBo;
    await albumService.setCover(body, getUserId());
    return c.json(result.ok());
  });

  // Query cover photo candidates for an album.
  app.post('/album/coverCandidates', async (c: Context) => {
    const { albumId } = await parseValidatedJson(c, albumIdRequestSchema, 8 * 1024);
    const candidates = await albumService.getCoverCandidates(albumId, getUserId());
    return c.json(result.ok(candidates));
  });

  // Add photos to album.
  app.post('/album/addPhoto', async (c: Context) => {
    const body = await parseValidatedJson(c, albumAddPhotoRequestSchema, 64 * 1024) as AlbumAddPhotoBo;
    const data = await albumService.addPhoto(body, getUserId());
    return c.json(result.ok(data));
  });

  // Remove photo associations from album.
  app.post('/album/removePhoto', async (c: Context) => {
    const body = await parseValidatedJson(c, albumRemovePhotoRequestSchema, 64 * 1024) as AlbumRemovePhotoBo;
    await albumService.removePhoto(body, getUserId());
    return c.json(result.ok());
  });

  // Toggle photo pin status in album (Max 3 pinned photos per album).
  app.post('/album/togglePinPhoto', async (c: Context) => {
    const body = await parseValidatedJson(c, albumTogglePinPhotoRequestSchema, 8 * 1024) as AlbumTogglePinPhotoBo;
    const data = await albumService.togglePinPhoto(body, getUserId());
    return c.json(result.ok(data));
  });

  // Modify album name.
  app.post('/album/setName', async (c: Context) => {
    const body = await parseValidatedJson(c, albumSetNameRequestSchema, 16 * 1024) as AlbumSetNameBo;
    await albumService.setName(body, getUserId());
    return c.json(result.ok());
  });

  // Reorder albums according to admin's custom grid arrangement.
  app.post('/album/reorder', async (c: Context) => {
    const body = await parseValidatedJson(c, albumReorderRequestSchema, 64 * 1024) as AlbumReorderBo;
    await albumService.reorder(body, getUserId());
    return c.json(result.ok());
  });

  // Archive album.
  app.post('/album/archive', async (c: Context) => {
    const body = await parseValidatedJson(c, albumIdRequestSchema, 8 * 1024) as AlbumArchiveBo;
    const userId = getUserId();
    await albumService.archive(body, userId);
    logSecurityAudit({
      action: 'ALBUM_ARCHIVE',
      userId,
      clientIp: getClientIp(c),
      targetId: body.albumId,
    });
    return c.json(result.ok());
  });

  // Unarchive album.
  app.post('/album/unarchive', async (c: Context) => {
    const body = await parseValidatedJson(c, albumIdRequestSchema, 8 * 1024) as AlbumArchiveBo;
    const userId = getUserId();
    await albumService.unarchive(body, userId);
    logSecurityAudit({
      action: 'ALBUM_UNARCHIVE',
      userId,
      clientIp: getClientIp(c),
      targetId: body.albumId,
    });
    return c.json(result.ok());
  });

  // Delete album (Guarded by Administrative Sudo Mode).
  app.post('/album/delete', async (c: Context) => {
    const userId = getUserId();
    await sudoService.requireSudo(userId);
    const body = await parseValidatedJson(c, albumIdRequestSchema, 8 * 1024) as AlbumDeleteBo;
    await albumService.delete(body, userId);
    logSecurityAudit({
      action: 'ALBUM_DELETE',
      userId,
      clientIp: getClientIp(c),
      targetId: body.albumId,
    });
    return c.json(result.ok());
  });
}
