import type { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { createId } from '@/server/lib/id';
import crypto from 'node:crypto';

// This module provides cryptographically signed visitor cookies (HMAC-SHA256) to prevent visitor ID tampering and metric manipulation.

export const VISITOR_COOKIE_NAME = 'naypict_vid';
export const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60;

const VISITOR_HKDF_SALT = Buffer.from('naypict:visitor-cookie-salt:v1', 'utf8');
const VISITOR_HKDF_INFO = Buffer.from('naypict:visitor-cookie-hmac:v1', 'utf8');
let devEphemeralSecret: string | null = null;

function getSigningSecret(): Buffer {
  let master = process.env.JWT_SECRET?.trim();
  if (!master) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('FATAL: JWT_SECRET must be configured in production for visitor cookie signing.');
    }
    if (!devEphemeralSecret) {
      devEphemeralSecret = crypto.randomBytes(32).toString('hex');
    }
    master = devEphemeralSecret;
  }
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(master, 'utf8'), VISITOR_HKDF_SALT, VISITOR_HKDF_INFO, 32));
}

// Generate an HMAC-SHA256 signature for a visitor ID
export function signVisitorId(vid: string): string {
  const secret = getSigningSecret();
  const hmac = crypto.createHmac('sha256', secret).update(vid).digest('base64url');
  return `${vid}.${hmac}`;
}

// Verify an HMAC-SHA256 signature for a signed visitor cookie value
export function verifySignedVisitorId(signedValue: string | undefined | null): string | null {
  if (!signedValue || typeof signedValue !== 'string') {
    return null;
  }

  const parts = signedValue.trim().split('.');
  if (parts.length !== 2) {
    return null;
  }

  const [vid, signature] = parts;
  if (!vid || !signature) {
    return null;
  }

  let secret: Buffer;
  try {
    secret = getSigningSecret();
  } catch {
    return null;
  }

  const expectedHmac = crypto.createHmac('sha256', secret).update(vid).digest('base64url');
  const sigBuf = Buffer.from(signature, 'utf8');
  const expectedBuf = Buffer.from(expectedHmac, 'utf8');

  if (sigBuf.length !== expectedBuf.length) {
    return null;
  }

  try {
    const isMatch = crypto.timingSafeEqual(sigBuf, expectedBuf);
    return isMatch ? vid : null;
  } catch {
    return null;
  }
}

// Resolve or create an authenticated visitor ID with active rolling renewal (never trusts explicit client IDs).
export function resolveSignedVisitorId(c: Context, _ignoredClientId?: string): string {
  const cookieVal = getCookie(c, VISITOR_COOKIE_NAME);
  let resolvedVid = verifySignedVisitorId(cookieVal);

  // If cookie was valid, renew it
  if (resolvedVid) {
    const signed = signVisitorId(resolvedVid);
    setCookie(c, VISITOR_COOKIE_NAME, signed, {
      path: '/',
      maxAge: ONE_YEAR_SECONDS,
      httpOnly: true,
      sameSite: 'Lax',
      secure: process.env.NODE_ENV === 'production',
    });
    return resolvedVid;
  }

  // Never trust or upgrade unsigned client-supplied cookies; always mint a fresh server-side visitor ID.
  resolvedVid = createId();

  const signed = signVisitorId(resolvedVid);
  setCookie(c, VISITOR_COOKIE_NAME, signed, {
    path: '/',
    maxAge: ONE_YEAR_SECONDS,
    httpOnly: true,
    sameSite: 'Lax',
    secure: process.env.NODE_ENV === 'production',
  });

  return resolvedVid;
}

