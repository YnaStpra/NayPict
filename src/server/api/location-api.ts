import type { Context, Hono } from 'hono';
import result from '@/server/model/result';
import { locationService } from '@/server/service/location-service';
import { settingService } from '@/server/service/setting-service';
import { checkIsAdmin } from '@/server/security/security';
import { getClientIp } from '@/server/lib/ip';
import { locationRateLimiter } from '@/server/lib/rate-limiter';
import type { HonoEnv } from '../hono/type';

// This module handles API endpoints for reverse geocoding photo GPS coordinates.

export function registerLocationApi(app: Hono<HonoEnv>) {

  // Public endpoint: Reverse geocode latitude and longitude into formatted address.
  app.get('/location/reverse', async (c: Context) => {
    const clientIp = getClientIp(c);
    const rateLimit = await locationRateLimiter.consume(clientIp);
    if (!rateLimit.allowed) {
      c.header('Retry-After', String(Math.ceil(rateLimit.resetMs / 1000)));
      return c.json(result.fail('location.rateLimited', 429), 429);
    }

    // Security: Enforce public GPS privacy policy when hidePublicGps is enabled (cold-start safe)
    if (await settingService.resolveIsPublicGpsHidden()) {
      const isAdmin = await checkIsAdmin(c);
      if (!isAdmin) {
        return c.json(result.ok({ address: '', latitude: 0, longitude: 0, mapsUrl: '' }));
      }
    }

    const latParam = c.req.query('lat');
    const lngParam = c.req.query('lng');

    if (!latParam || !lngParam) {
      return c.json(result.ok({ address: '', latitude: 0, longitude: 0, mapsUrl: '' }));
    }

    const lat = parseFloat(latParam);
    const lng = parseFloat(lngParam);

    if (
      isNaN(lat) ||
      isNaN(lng) ||
      !isFinite(lat) ||
      !isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      return c.json(result.ok({ address: '', latitude: 0, longitude: 0, mapsUrl: '' }));
    }

    const quantizedLat = Math.round(lat * 10000) / 10000;
    const quantizedLng = Math.round(lng * 10000) / 10000;
    const res = await locationService.reverseGeocode(quantizedLat, quantizedLng);
    return c.json(result.ok(res));
  });
}
