interface ContentSecurityPolicyOptions {
  nonce: string;
  mediaGatewayUrl?: string;
  externalOrigins?: string[];
  isDevelopment?: boolean;
}

export function normalizeCspOrigin(
  value: string,
  isDevelopment = false,
): string | null {
  try {
    const url = new URL(value.trim());
    const allowedProtocol =
      url.protocol === "https:" || (isDevelopment && url.protocol === "http:");
    if (!allowedProtocol || url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function createContentSecurityPolicy({
  nonce,
  mediaGatewayUrl,
  externalOrigins = [],
  isDevelopment = false,
}: ContentSecurityPolicyOptions): string {
  const configuredOrigins = [
    ...externalOrigins,
    ...(mediaGatewayUrl ? [mediaGatewayUrl] : []),
  ]
    .map((origin) => normalizeCspOrigin(origin, isDevelopment))
    .filter((origin): origin is string => Boolean(origin));
  const explicitOrigins = [...new Set(configuredOrigins)];
  const imageSources = [
    "'self'",
    "data:",
    "blob:",
    "https://*.tile.openstreetmap.org",
    "https://challenges.cloudflare.com",
    ...explicitOrigins,
  ];
  const mediaSources = ["'self'", "blob:", ...explicitOrigins];
  const connectSources = [
    "'self'",
    "https://challenges.cloudflare.com",
    "https://nominatim.openstreetmap.org",
    "https://*.tile.openstreetmap.org",
    "https://*.r2.cloudflarestorage.com",
    "https://*.amazonaws.com",
    "https://*.workers.dev",
    "https://*.r2.dev",
    ...explicitOrigins,
    ...(isDevelopment ? ["ws:", "wss:"] : []),
  ];

  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' https://challenges.cloudflare.com`,
    "frame-src 'self' https://challenges.cloudflare.com",
    "style-src 'self' 'unsafe-inline'",
    `img-src ${imageSources.join(" ")}`,
    `media-src ${mediaSources.join(" ")}`,
    "font-src 'self' data:",
    "worker-src 'self' blob:",
    "child-src 'self' https://challenges.cloudflare.com",
    "manifest-src 'self'",
    `connect-src ${connectSources.join(" ")}`,
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "upgrade-insecure-requests",
    "report-uri /api/csp-report",
    "report-to csp-endpoint",
  ].join("; ");
}
