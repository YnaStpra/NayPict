import type { Hono, Context } from 'hono';
import { getCookie } from 'hono/cookie';
import result from '@/server/model/result';
import { reactionService } from '@/server/service/reaction-service';
import { type PhotoReactionAddBo, type PhotoReactionsQueryBo } from '@/server/entity/bo/reaction';
import { getClientIp } from '@/server/lib/ip';
import { reactionRateLimiter } from '@/server/lib/rate-limiter';
import { checkIsAdmin } from '@/server/security/security';
import type { HonoEnv } from '../hono/type';

// This module registers endpoints for photo micro-reactions and public likes.

import { resolveSignedVisitorId, verifySignedVisitorId, VISITOR_COOKIE_NAME } from '@/server/lib/visitor-cookie';

export function registerReactionApi(app: Hono<HonoEnv>) {
  // Query photo reactions and visitor state without emitting Set-Cookie on edge-cacheable read responses.
  app.post('/photo/reactions', async (c: Context) => {
    c.header('Cache-Control', 'public, max-age=5, s-maxage=15, stale-while-revalidate=60');
    c.header('CDN-Cache-Control', 'public, s-maxage=15, stale-while-revalidate=60');
    c.header('Vary', 'Cookie');
    const body = await c.req.json<PhotoReactionsQueryBo>().catch(() => ({ photoId: '' } as PhotoReactionsQueryBo));
    const visitorId = verifySignedVisitorId(getCookie(c, VISITOR_COOKIE_NAME)) || '';
    const data = await reactionService.getPhotoReactions(body.photoId, visitorId);
    return c.json(result.ok(data));
  });

  // Add or toggle a photo reaction or like (Public, rate limited).
  app.post('/photo/reaction/add', async (c: Context) => {
    const clientIp = getClientIp(c);
    const rateLimit = await reactionRateLimiter.consume(clientIp);
    if (!rateLimit.allowed) {
      c.header('Retry-After', String(Math.ceil(rateLimit.resetMs / 1000)));
      return c.json(result.fail('reaction.tooManyRequests', 429), 429);
    }

    const body = await c.req.json<PhotoReactionAddBo>().catch(() => ({ photoId: '', visitorId: '', reactionType: 'love' as const }));
    const visitorId = resolveSignedVisitorId(c);

    // If request is from authenticated Admin, do NOT record reactions or mutate public insight stats
    const isAdmin = await checkIsAdmin(c);
    if (isAdmin) {
      const data = await reactionService.getPhotoReactions(body.photoId, visitorId);
      return c.json(result.ok(data));
    }

    const data = await reactionService.addPhotoReaction({ ...body, visitorId });
    return c.json(result.ok(data));
  });
}
