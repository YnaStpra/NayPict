import type { Context } from "hono";
import { isIP } from "node:net";

// This module resolves trusted client IP addresses with Cloudflare network verification.

// Determine whether Cloudflare proxy headers can be trusted in the current deployment runtime.
export function isCloudflareProxyTrusted(): boolean {
  if (process.env.TRUST_CLOUDFLARE_HEADERS === "false") {
    return false;
  }
  if (
    process.env.TRUST_CLOUDFLARE_HEADERS === "true" ||
    Boolean(process.env.CF_PAGES)
  ) {
    return true;
  }
  if (process.env.VERCEL === "1") {
    return true;
  }
  // Outside production (local dev / unit tests), trust CF headers only when generic proxy mode is off
  return (
    process.env.NODE_ENV !== "production" &&
    process.env.TRUST_PROXY_HEADERS !== "true"
  );
}

// Extract the trusted client IP address prioritizing Cloudflare's validated cf-connecting-ip.
export function getClientIp(c: Context): string {
  // 1. Cloudflare network-verified connecting IP (only trusted when Cloudflare edge provenance is enabled)
  if (isCloudflareProxyTrusted()) {
    const cfRay = c.req.header("cf-ray")?.trim();
    const cfConnectingIp = c.req.header("cf-connecting-ip")?.trim();
    if (cfRay && cfConnectingIp && isValidIp(cfConnectingIp)) {
      return cfConnectingIp;
    }
  }

  // 2. Vercel network-verified edge header (stripped and set exclusively by Vercel Edge infrastructure)
  if (process.env.VERCEL === "1") {
    const vercelForwarded = c.req.header("x-vercel-forwarded-for");
    if (vercelForwarded) {
      const parts = vercelForwarded
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean);
      for (let i = 0; i < parts.length; i++) {
        if (isUsableProxyClientIp(parts[i])) {
          return parts[i];
        }
      }
    }
  }

  // Only trust generic proxy headers when running behind a verified platform proxy or non-production environment
  const isTrustedProxyEnv =
    process.env.NODE_ENV !== "production" ||
    Boolean(
      process.env.VERCEL ||
      process.env.CF_PAGES ||
      process.env.TRUST_PROXY_HEADERS === "true",
    );

  if (!isTrustedProxyEnv) {
    return "unknown";
  }

  // 3. Direct edge proxy header (Vercel / reverse proxy)
  const xRealIp = c.req.header("x-real-ip")?.trim();
  if (xRealIp && isUsableProxyClientIp(xRealIp)) {
    return xRealIp;
  }

  // 4. Fallback to rightmost valid IP in x-forwarded-for (appended by the nearest trusted reverse proxy)
  const forwardedFor = c.req.header("x-forwarded-for");
  if (forwardedFor) {
    const parts = forwardedFor
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    for (let i = parts.length - 1; i >= 0; i--) {
      if (isUsableProxyClientIp(parts[i])) {
        return parts[i];
      }
    }
  }

  return "unknown";
}

// Validate that an IP address string conforms to standard canonical IPv4 or IPv6 syntax.
export function isValidIp(ip: string): boolean {
  if (!ip || typeof ip !== "string" || ip.length > 45) return false;
  const clean = ip.trim();
  // node:net isIP returns 4 for IPv4, 6 for IPv6, and 0 for invalid.
  // It natively rejects leading zero octets (octal attacks) and malformed representations.
  return isIP(clean) !== 0;
}

// Reject proxy-injected loopback and RFC1918 values while preserving valid public/documentation IP test values.
function isUsableProxyClientIp(ip: string): boolean {
  if (!isValidIp(ip)) return false;
  const clean = ip.trim().toLowerCase();
  if (isIP(clean) === 4) {
    const [a, b] = clean.split(".").map(Number);
    return !(
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  return !(
    clean === "::1" ||
    clean === "::" ||
    clean.startsWith("fc") ||
    clean.startsWith("fd") ||
    clean.startsWith("fe8") ||
    clean.startsWith("fe9") ||
    clean.startsWith("fea") ||
    clean.startsWith("feb")
  );
}

// Determine if an IP address belongs to private, loopback, link-local, or cloud metadata ranges.
export function isPrivateOrReservedIp(ip: string): boolean {
  if (!isValidIp(ip)) return true;
  const clean = ip.trim().toLowerCase();
  const version = isIP(clean);

  // IPv4 range checks
  if (version === 4) {
    const parts = clean.split(".").map(Number);
    const [a, b, c] = parts;

    // 0.0.0.0/8 (Current network)
    if (a === 0) return true;
    // 10.0.0.0/8 (RFC 1918 Private)
    if (a === 10) return true;
    // 127.0.0.0/8 (Loopback)
    if (a === 127) return true;
    // 169.254.0.0/16 (Link-local / Cloud metadata service 169.254.169.254)
    if (a === 169 && b === 254) return true;
    // 172.16.0.0/12 (RFC 1918 Private: 172.16.0.0 – 172.31.255.255)
    if (a === 172 && b >= 16 && b <= 31) return true;
    // 192.168.0.0/16 (RFC 1918 Private)
    if (a === 192 && b === 168) return true;
    // 100.64.0.0/10 (Shared address space / Carrier-grade NAT: 100.64.0.0 – 100.127.255.255)
    if (a === 100 && b >= 64 && b <= 127) return true;
    // 192.0.0.0/24 (IETF Protocol Assignments)
    if (a === 192 && b === 0 && c === 0) return true;
    // 192.0.2.0/24 (TEST-NET-1)
    if (a === 192 && b === 0 && c === 2) return true;
    // 198.18.0.0/15 (Network benchmark testing: 198.18.0.0 – 198.19.255.255)
    if (a === 198 && (b === 18 || b === 19)) return true;
    // 198.51.100.0/24 (TEST-NET-2)
    if (a === 198 && b === 51 && c === 100) return true;
    // 203.0.113.0/24 (TEST-NET-3)
    if (a === 203 && b === 0 && c === 113) return true;
    // 224.0.0.0/4 (Multicast: 224 - 239)
    if (a >= 224 && a <= 239) return true;
    // 240.0.0.0/4 (Reserved / Future use: 240 - 255)
    if (a >= 240) return true;

    return false;
  }

  // IPv6 range checks
  if (version === 6) {
    if (
      clean === "::1" ||
      clean === "::" ||
      clean === "0:0:0:0:0:0:0:1" ||
      clean === "0:0:0:0:0:0:0:0" ||
      clean.startsWith("fe8") ||
      clean.startsWith("fe9") ||
      clean.startsWith("fea") ||
      clean.startsWith("feb") || // fe80::/10 link-local
      clean.startsWith("fc") || // fc00::/7 unique-local
      clean.startsWith("fd") || // fd00::/8 unique-local
      clean.startsWith("ff") || // ff00::/8 multicast
      clean.startsWith("2001:db8:") || // documentation
      clean.startsWith("2001:0:") || // Teredo
      clean.startsWith("2002:") || // 6to4
      clean.startsWith("64:ff9b:") || // NAT64
      clean.startsWith("::ffff:") // IPv4-mapped (internal translation)
    ) {
      return true;
    }

    // IPv4-compatible IPv6 (e.g. ::127.0.0.1, ::169.254.169.254)
    if (
      clean.startsWith("::") &&
      clean.slice(2).includes(".") &&
      isPrivateOrReservedIp(clean.slice(2))
    ) {
      return true;
    }
  }

  return false;
}

// Verify that an IP address is a valid, publicly routable Internet address.
export function isPublicIp(ip: string): boolean {
  return isValidIp(ip) && !isPrivateOrReservedIp(ip);
}
