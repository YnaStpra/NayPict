import type { Context } from 'hono';

export interface ResolvedWebauthnRp {
  rpName: string;
  rpID: string;
  expectedOrigins: string[];
}

function parseOriginHostname(raw: string): string {
  try {
    return new URL(raw.includes('://') ? raw : `https://${raw}`).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function getAllowedRpHostnames(): Set<string> {
  const hosts = new Set<string>(['localhost', '127.0.0.1']);
  const envCandidates = [
    process.env.WEBAUTHN_RP_ID,
    process.env.WEBAUTHN_ORIGIN,
    process.env.APP_URL,
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.NEXT_PUBLIC_SITE_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL,
    process.env.VERCEL_URL,
    ...(process.env.ALLOWED_DOMAINS ? process.env.ALLOWED_DOMAINS.split(',') : []),
  ];
  for (const val of envCandidates) {
    if (!val?.trim()) continue;
    const h = parseOriginHostname(val.trim());
    if (h) hosts.add(h);
  }
  return hosts;
}

function isAllowedRpHost(hostname: string, allowedHosts: Set<string>): boolean {
  if (allowedHosts.has(hostname)) return true;
  for (const allowed of allowedHosts) {
    if (allowed !== 'localhost' && allowed !== '127.0.0.1' && hostname.endsWith(`.${allowed}`)) {
      return true;
    }
  }
  return false;
}

/**
 * Resolve WebAuthn Relying Party ID and trusted origins strictly from allowlisted hostnames
 * and environment configuration so spoofed Host/Origin headers are never accepted as an RP.
 */
export function resolveWebauthnRpConfig(c: Context): ResolvedWebauthnRp {
  const rpName = process.env.TITLE?.trim() || 'NayPict';
  const allowedHosts = getAllowedRpHostnames();

  const configuredOrigin = process.env.WEBAUTHN_ORIGIN?.trim() || process.env.APP_URL?.trim() || process.env.NEXT_PUBLIC_APP_URL?.trim();
  const originHeader = c.req.header('origin')?.trim() || '';
  const hostHeader = (c.req.header('x-forwarded-host') || c.req.header('host') || '').split(',')[0].trim();

  let chosenOrigin = '';
  let chosenHost = '';

  if (originHeader) {
    try {
      const originUrl = new URL(originHeader);
      const originHostname = originUrl.hostname.toLowerCase();
      if (
        (originUrl.protocol === 'https:' || (originUrl.protocol === 'http:' && (originHostname === 'localhost' || originHostname === '127.0.0.1'))) &&
        isAllowedRpHost(originHostname, allowedHosts)
      ) {
        chosenOrigin = originUrl.origin;
        chosenHost = originHostname;
      }
    } catch {
      // Ignore malformed origin header
    }
  }

  if (!chosenOrigin && hostHeader) {
    const headerHostOnly = parseOriginHostname(hostHeader);
    if (isAllowedRpHost(headerHostOnly, allowedHosts)) {
      const proto = headerHostOnly === 'localhost' || headerHostOnly === '127.0.0.1' ? 'http' : 'https';
      chosenOrigin = `${proto}://${hostHeader}`;
      chosenHost = headerHostOnly;
    }
  }

  if (!chosenOrigin && configuredOrigin) {
    try {
      const cfgUrl = new URL(configuredOrigin.includes('://') ? configuredOrigin : `https://${configuredOrigin}`);
      chosenOrigin = cfgUrl.origin;
      chosenHost = cfgUrl.hostname.toLowerCase();
    } catch {
      // Fallback below
    }
  }

  const explicitRpId = process.env.WEBAUTHN_RP_ID?.trim().toLowerCase();
  const rpID = explicitRpId || chosenHost || 'localhost';

  const expectedOrigins = new Set<string>();
  if (chosenOrigin) expectedOrigins.add(chosenOrigin);
  if (configuredOrigin) {
    try {
      expectedOrigins.add(new URL(configuredOrigin.includes('://') ? configuredOrigin : `https://${configuredOrigin}`).origin);
    } catch {}
  }
  if (expectedOrigins.size === 0) {
    expectedOrigins.add(rpID === 'localhost' || rpID === '127.0.0.1' ? `http://${rpID}:3000` : `https://${rpID}`);
  }

  return {
    rpName,
    rpID,
    expectedOrigins: Array.from(expectedOrigins),
  };
}
