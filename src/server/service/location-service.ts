// This module provides reverse geocoding services to convert photo GPS coordinates into readable addresses.

interface ReverseGeocodeResult {
  address: string;
  latitude: number;
  longitude: number;
  mapsUrl: string;
  city?: string;
  region?: string;
  country?: string;
}

// In-memory cache for reverse geocoding results to minimize external API requests (bounded LRU, max 1,000 entries).
const addressCache = new Map<string, ReverseGeocodeResult>();

function setAddressCache(key: string, result: ReverseGeocodeResult): void {
  if (addressCache.size >= 1000) {
    const oldest = addressCache.keys().next().value;
    if (oldest) addressCache.delete(oldest);
  }
  addressCache.set(key, result);
}

// Sanitize external geocoder address strings against HTML/script injection and control characters
function sanitizeAddressText(text?: string | null): string {
  if (!text) return '';
  return text
    .replace(/<[^>]*>?/gm, '') // Strip HTML tags
    .replace(/javascript:/gi, '') // Strip pseudo-protocol
    .replace(/data:\s*text\/html/gi, '') // Strip data URIs
    .replace(/[\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F]/g, '') // Strip control characters
    .trim()
    .slice(0, 500);
}

const locationService = {

  // Reverse geocode latitude and longitude into a formatted human-readable address.
  async reverseGeocode(latitude: number, longitude: number): Promise<ReverseGeocodeResult> {
    const rawLat = Number(latitude);
    const rawLng = Number(longitude);

    if (
      isNaN(rawLat) ||
      isNaN(rawLng) ||
      !isFinite(rawLat) ||
      !isFinite(rawLng) ||
      rawLat < -90 ||
      rawLat > 90 ||
      rawLng < -180 ||
      rawLng > 180
    ) {
      return {
        address: '',
        latitude: isNaN(rawLat) ? 0 : rawLat,
        longitude: isNaN(rawLng) ? 0 : rawLng,
        mapsUrl: '',
      };
    }

    // Quantize coordinates to 4 decimal places (~11m resolution) to maximize cache hits and prevent provider flooding
    const lat = Math.round(rawLat * 10000) / 10000;
    const lng = Math.round(rawLng * 10000) / 10000;
    const mapsUrl = `https://www.google.com/maps?q=${lat},${lng}`;

    // Cache key rounded to 4 decimal places (approx. 11 meter precision, street & venue resolution)
    const cacheKey = `${lat.toFixed(4)},${lng.toFixed(4)}`;
    if (addressCache.has(cacheKey)) {
      return addressCache.get(cacheKey)!;
    }

    // Check persistent distributed cache (Upstash Redis / DB cache)
    try {
      const { cache } = await import('@/server/infra/cache');
      const persisted = await cache.get<ReverseGeocodeResult>(`geo:${cacheKey}`);
      if (persisted && persisted.address) {
        setAddressCache(cacheKey, persisted);
        return persisted;
      }
    } catch {}

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 2500);

      // Query OpenStreetMap Nominatim reverse geocoder
      const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1`;
      const response = await fetch(url, {
        signal: controller.signal,
        redirect: 'error',
        headers: {
          'User-Agent': 'NayPict-PhotoGallery/1.0 (https://naypict.vercel.app)',
          'Accept-Language': 'id,en;q=0.9',
        },
      });
      clearTimeout(timeout);

      if (!response.ok) {
        throw new Error(`Nominatim error: ${response.status}`);
      }

      const data = await response.json();
      let formattedAddress = '';
      let detectedCity: string | undefined;
      let detectedRegion: string | undefined;
      let detectedCountry: string | undefined;

      if (data && data.address) {
        const a = data.address;
        const parts: string[] = [];

        // Road / Street
        if (a.road) parts.push(a.road);
        if (a.house_number) parts.push(`No.${a.house_number}`);
        if (a.neighbourhood && a.neighbourhood !== a.road) parts.push(a.neighbourhood);
        if (a.suburb) parts.push(a.suburb);
        if (a.village && a.village !== a.suburb) parts.push(a.village);
        if (a.city_district) {
          const district = a.city_district.startsWith('Kecamatan') || a.city_district.startsWith('Kec.')
            ? a.city_district
            : `Kec. ${a.city_district}`;
          parts.push(district);
        }
        if (a.city || a.town || a.municipality || a.county) {
          const rawCity = a.city || a.town || a.municipality || a.county;
          parts.push(rawCity);
          detectedCity = rawCity;
        }
        if (a.state) {
          parts.push(a.state);
          detectedRegion = a.state;
        }
        if (a.postcode) parts.push(a.postcode);
        if (a.country) {
          parts.push(a.country);
          detectedCountry = a.country;
        }

        formattedAddress = parts.filter(Boolean).join(', ');
      }

      if (!formattedAddress && data?.display_name) {
        formattedAddress = data.display_name;
      }

      // Fallback to formatted coordinates if no address found
      if (!formattedAddress) {
        const latText = `${Math.abs(lat).toFixed(4)}°${lat >= 0 ? 'N' : 'S'}`;
        const lngText = `${Math.abs(lng).toFixed(4)}°${lng >= 0 ? 'E' : 'W'}`;
        formattedAddress = `${latText}, ${lngText}`;
      }

      const safeAddress = sanitizeAddressText(formattedAddress);

      const result: ReverseGeocodeResult = {
        address: safeAddress,
        latitude: lat,
        longitude: lng,
        mapsUrl,
        city: detectedCity ? sanitizeAddressText(detectedCity) : undefined,
        region: detectedRegion ? sanitizeAddressText(detectedRegion) : undefined,
        country: detectedCountry ? sanitizeAddressText(detectedCountry) : undefined,
      };

      setAddressCache(cacheKey, result);

      // Persist to distributed cache (30-day TTL) to survive serverless instance restarts
      void import('@/server/infra/cache').then(({ cache }) => {
        return cache.set(`geo:${cacheKey}`, result as unknown as Record<string, unknown>, { ttl: 86400 * 30 });
      }).catch(() => {});

      return result;
    } catch (err) {
      console.warn('[LOCATION] Reverse geocoding failed, using coordinates fallback:', err);
      const latText = `${Math.abs(lat).toFixed(4)}°${lat >= 0 ? 'N' : 'S'}`;
      const lngText = `${Math.abs(lng).toFixed(4)}°${lng >= 0 ? 'E' : 'W'}`;
      const fallback = `${latText}, ${lngText}`;
      const fallbackResult: ReverseGeocodeResult = {
        address: fallback,
        latitude: lat,
        longitude: lng,
        mapsUrl,
      };

      // Cache fallback result with short 10-minute TTL to prevent repeated timeout storms during rate limits
      setAddressCache(cacheKey, fallbackResult);
      void import('@/server/infra/cache').then(({ cache }) => {
        return cache.set(`geo:${cacheKey}`, fallbackResult as unknown as Record<string, unknown>, { ttl: 600 });
      }).catch(() => {});

      return fallbackResult;
    }
  },
};

export { locationService };
export type { ReverseGeocodeResult };
