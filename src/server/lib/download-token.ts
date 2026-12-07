import crypto from 'node:crypto';

/**
 * Short-Lived HMAC Signed Download Token Utility.
 * Prevents hotlinking, scraping, and link leeching of full-resolution media downloads.
 */

// Ephemeral cryptographically random fallback secret generated on process boot for non-production environments
const ephemeralFallbackSecret = crypto.randomBytes(32).toString('hex');

const HKDF_SALT = Buffer.from('naypict:download-salt:v1', 'utf8');
const HKDF_INFO = Buffer.from('naypict:download-token:v1', 'utf8');

function getDownloadSigningKey(): Buffer {
  const secret = process.env.DOWNLOAD_SIGNING_SECRET?.trim() ||
    process.env.JWT_SECRET?.trim() ||
    process.env.MEDIA_GATEWAY_SECRET?.trim();

  const rawMaterial = secret || (
    process.env.NODE_ENV === 'production'
      ? (() => {
          throw new Error('FATAL: [SECURITY] DOWNLOAD_SIGNING_SECRET, JWT_SECRET, or MEDIA_GATEWAY_SECRET must be configured in production to prevent download token forgery.');
        })()
      : ephemeralFallbackSecret
  );

  // Domain-separated HKDF key derivation ensures JWT_SECRET is never reused as a raw HMAC key
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(rawMaterial, 'utf8'), HKDF_SALT, HKDF_INFO, 32));
}

/**
 * Validates that a fallback download redirect URL targets either a safe local route
 * or an explicitly configured media storage / gateway hostname over HTTPS.
 */
export function isAllowedStorageRedirectUrl(target: string, allowedDomains: string[]): boolean {
  const trimmed = target.trim();
  if (!trimmed || /[\r\n\0]/.test(trimmed)) {
    return false;
  }

  const isSafeLocalPath = trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('\\');
  if (isSafeLocalPath) {
    return true;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return false;
  }

  const targetHost = parsed.hostname.toLowerCase();
  const normalizedAllowedHosts = allowedDomains
    .map((entry) => {
      const val = entry?.trim();
      if (!val) return '';
      try {
        return new URL(val.includes('://') ? val : `https://${val}`).hostname.toLowerCase();
      } catch {
        return '';
      }
    })
    .filter(Boolean);

  return normalizedAllowedHosts.some(
    (allowedHost) => targetHost === allowedHost || targetHost.endsWith(`.${allowedHost}`)
  );
}

/**
 * Creates a signed HMAC-SHA256 download token valid for the specified duration (default 15 minutes / 900 seconds).
 */
export function createSignedDownloadToken(
  key: string,
  expiresInSeconds: number = 900
): { token: string; exp: number } {
  const exp = Math.floor(Date.now() / 1000) + Math.max(60, expiresInSeconds);
  const signingKey = getDownloadSigningKey();
  const payload = `${key}:${exp}`;
  const token = crypto.createHmac('sha256', signingKey).update(payload).digest('hex');
  return { token, exp };
}

/**
 * Validates a signed HMAC-SHA256 download token against expiration and key matching.
 * Performs constant-time timing-safe comparison to prevent timing side-channel attacks.
 */
export function verifySignedDownloadToken(
  key: string,
  token: string | undefined,
  exp: number | string | undefined
): boolean {
  if (!key || !token || !exp) {
    return false;
  }

  const cleanToken = token.trim();
  const cleanExp = String(exp).trim();
  if (!/^[a-f0-9]{64}$/i.test(cleanToken) || !/^\d+$/.test(cleanExp)) {
    return false;
  }

  const numericExp = Number.parseInt(cleanExp, 10);
  if (!Number.isSafeInteger(numericExp) || numericExp <= 0) {
    return false;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  // Expired token check (allow 30-second clock skew buffer)
  if (nowSec > numericExp + 30) {
    return false;
  }

  const signingKey = getDownloadSigningKey();
  const payload = `${key}:${numericExp}`;
  const expectedToken = crypto.createHmac('sha256', signingKey).update(payload).digest('hex');

  const givenBuffer = Buffer.from(cleanToken, 'hex');
  const expectedBuffer = Buffer.from(expectedToken, 'hex');

  if (givenBuffer.length !== expectedBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(givenBuffer, expectedBuffer);
}

/**
 * Constructs a full signed download URL with query parameters.
 */
export function buildSignedDownloadUrl(
  key: string,
  expiresInSeconds: number = 900,
  baseUrl: string = '/media/'
): string {
  const { token, exp } = createSignedDownloadToken(key, expiresInSeconds);
  const encodedKey = encodeURIComponent(key);
  const cleanBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  return `${cleanBase}${encodedKey}?download=1&token=${token}&exp=${exp}`;
}
