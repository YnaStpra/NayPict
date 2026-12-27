// This module exposes only public photo derivatives from a private Cloudflare R2 bucket.

const PUBLIC_PREFIXES = Object.freeze(["previews/", "thumbnails/", "videos/"])
const VIDEO_EXTENSIONS = Object.freeze([".mp4", ".webm", ".mov", ".m4v", ".mkv"])
const READ_METHODS = Object.freeze(["GET", "HEAD"])
const ALLOW_METHODS = "GET, HEAD, OPTIONS"
const ALLOW_HEADERS = "Accept, If-Match, If-Modified-Since, If-None-Match, If-Unmodified-Since, Range"
const EXPOSE_HEADERS = "Content-Length, Content-Type, Content-Range, ETag, Last-Modified, Accept-Ranges"
const PUBLIC_CACHE_CONTROL = "public, max-age=31536000, immutable"
const SAFE_MEDIA_CONTENT_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/gif",
  "image/heic",
  "image/heif",
  "video/mp4",
  "video/webm",
  "video/quicktime",
])

// Resolve APP_URL to one canonical HTTP origin and fail closed for invalid configuration.
function resolveAllowedOrigin(appUrl) {
  if (!appUrl) return null

  try {
    const url = new URL(appUrl)
    if (url.protocol !== "https:" && url.protocol !== "http:") return null
    return url.origin
  } catch {
    return null
  }
}

// Check if an HTTP Origin or Referer URL belongs to an approved domain.
function isTrustedUrlDomain(urlString, allowedOrigin, env) {
  if (!urlString) return true
  if (urlString === allowedOrigin) return true
  try {
    const parsed = new URL(urlString)
    const host = parsed.hostname.toLowerCase()
    const allowedHost = allowedOrigin ? new URL(allowedOrigin).hostname.toLowerCase() : ""
    const isAllowedLoopback = allowedHost === "localhost" || allowedHost === "127.0.0.1"
    if ((host === "localhost" || host === "127.0.0.1") && (isAllowedLoopback || env?.ALLOW_LOCALHOST_CORS === "true")) {
      return true
    }

    if (allowedHost && (host === allowedHost || host.endsWith(`.${allowedHost}`))) {
      return true
    }

    const envDomains = env?.ALLOWED_DOMAINS ? String(env.ALLOWED_DOMAINS).split(",").map((d) => d.trim().toLowerCase()).filter(Boolean) : []
    if (envDomains.some((d) => host === d || host.endsWith(`.${d}`))) return true
  } catch {}
  return false
}

// Check if an HTTP origin belongs to approved environments.
function isOriginAllowed(origin, allowedOrigin, env) {
  return isTrustedUrlDomain(origin, allowedOrigin, env)
}

// Check if an HTTP referer belongs to approved environments (Anti-Hotlinking).
function isRefererAllowed(referer, allowedOrigin, env) {
  return isTrustedUrlDomain(referer, allowedOrigin, env)
}


// Build the CORS and defensive response headers for public media derivatives.
function buildBaseHeaders(allowedOrigin, requestOrigin, env) {
  const allowOrigin = requestOrigin && isOriginAllowed(requestOrigin, allowedOrigin, env)
    ? requestOrigin
    : allowedOrigin
  return new Headers({
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": ALLOW_METHODS,
    "Access-Control-Allow-Headers": ALLOW_HEADERS,
    "Access-Control-Expose-Headers": EXPOSE_HEADERS,
    "Cross-Origin-Resource-Policy": "cross-origin",
    "Vary": "Origin, Accept",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox;",
    "X-Frame-Options": "SAMEORIGIN",
  })
}

// Return a non-cacheable plain-text error with the fixed application CORS policy.
function errorResponse(message, status, allowedOrigin, extraHeaders = {}, requestOrigin, env) {
  const headers = buildBaseHeaders(allowedOrigin, requestOrigin, env)
  headers.set("Cache-Control", "no-store")
  headers.set("Content-Type", "text/plain; charset=utf-8")

  for (const [name, value] of Object.entries(extraHeaders)) {
    headers.set(name, value)
  }

  return new Response(message, { status, headers })
}

// Decode the URL pathname into the exact R2 object key without accepting malformed escapes.
function parseObjectKey(url) {
  const encodedKey = url.pathname.replace(/^\/+/, "")

  try {
    let key = decodeURIComponent(encodedKey)
    if (key.includes("%")) {
      try {
        const doubleDecoded = decodeURIComponent(key)
        if (doubleDecoded !== key) {
          key = doubleDecoded
        }
      } catch {}
    }
    return key
  } catch {
    return null
  }
}

// Check that a key is a concrete object below one of the public derivative/video prefixes or standalone root video.
function isPublicObjectKey(key) {
  if (!key || typeof key !== "string" || key.includes("\0")) return false
  // Strict prefix isolation: originals, backups, and path-traversal attempts must NEVER be served directly by media gateway
  if (key.startsWith("originals/") || key.startsWith("backups/") || /(^|[\\/])\.\.($|[\\/])/.test(key)) {
    return false
  }
  if (PUBLIC_PREFIXES.some((prefix) => key.startsWith(prefix) && key.length > prefix.length)) {
    return true
  }
  const lowerKey = key.toLowerCase()
  return !lowerKey.includes("/") && VIDEO_EXTENSIONS.some((ext) => lowerKey.endsWith(ext))
}

// Permit requests without CORS context or with an approved origin.
function isRequestOriginAllowed(request, allowedOrigin, env) {
  const requestOrigin = request.headers.get("Origin")
  return isOriginAllowed(requestOrigin, allowedOrigin, env)
}

// Check whether a request asks R2 to evaluate HTTP cache preconditions.
function isConditionalRequest(request) {
  return ["If-Match", "If-Modified-Since", "If-None-Match", "If-Unmodified-Since"]
    .some((name) => request.headers.has(name))
}

// Build one canonical cache key so query parameters cannot be used to bypass edge caching.
function buildCacheRequest(requestUrl, key) {
  const url = new URL(requestUrl)
  url.pathname = `/${key.split("/").map((segment) => encodeURIComponent(segment)).join("/")}`
  url.search = ""
  url.hash = ""
  return new Request(url.toString(), { method: "GET" })
}

// Convert R2 HTTP metadata into immutable public derivative response headers.
function buildObjectHeaders(object, allowedOrigin, requestOrigin, env) {
  const headers = buildBaseHeaders(allowedOrigin, requestOrigin, env)
  object.writeHttpMetadata(headers)
  headers.set("Cache-Control", PUBLIC_CACHE_CONTROL)
  headers.set("ETag", object.httpEtag)
  headers.set("Last-Modified", object.uploaded.toUTCString())
  headers.set("Accept-Ranges", "bytes")
  if ("range" in object && object.range) {
    const start = object.range.offset ?? 0
    const sliceLength = ("length" in object.range && typeof object.range.length === "number")
      ? object.range.length
      : Math.max(0, object.size - start)
    const end = Math.max(start, start + sliceLength - 1)
    const total = object.size
    headers.set("Content-Range", `bytes ${start}-${end}/${total}`)
    headers.set("Content-Length", String(sliceLength))
  } else {
    headers.set("Content-Length", String(object.size))
  }

  if (!headers.has("Content-Type")) {
    headers.set("Content-Type", "application/octet-stream")
  } else {
    const rawType = headers.get("Content-Type").split(";")[0].trim().toLowerCase()
    headers.set(
      "Content-Type",
      SAFE_MEDIA_CONTENT_TYPES.has(rawType) ? rawType : "application/octet-stream"
    )
  }

  return headers
}

// Compare an HTTP ETag list with the stored R2 ETag, accepting weak cache validators.
function matchesEtag(headerValue, objectEtag) {
  if (!headerValue) return false
  if (headerValue.trim() === "*") return true

  const normalizedObjectEtag = objectEtag.replace(/^W\//, "")
  return headerValue.split(",")
    .map((value) => value.trim().replace(/^W\//, ""))
    .includes(normalizedObjectEtag)
}

// Evaluate HEAD request preconditions without downloading the R2 object body.
function getHeadPreconditionStatus(request, object) {
  const ifMatch = request.headers.get("If-Match")
  if (ifMatch && !matchesEtag(ifMatch, object.httpEtag)) return 412

  const ifUnmodifiedSince = request.headers.get("If-Unmodified-Since")
  if (ifUnmodifiedSince) {
    const deadline = Date.parse(ifUnmodifiedSince)
    if (!Number.isNaN(deadline) && object.uploaded.getTime() > deadline) return 412
  }

  const ifNoneMatch = request.headers.get("If-None-Match")
  if (ifNoneMatch && matchesEtag(ifNoneMatch, object.httpEtag)) return 304

  const ifModifiedSince = request.headers.get("If-Modified-Since")
  if (!ifNoneMatch && ifModifiedSince) {
    const deadline = Date.parse(ifModifiedSince)
    if (!Number.isNaN(deadline) && object.uploaded.getTime() <= deadline) return 304
  }

  return null
}

// Return a bodyless conditional response without an incorrect representation length.
function conditionalResponse(status, headers) {
  const responseHeaders = new Headers(headers)
  responseHeaders.delete("Content-Length")
  return new Response(null, { status, headers: responseHeaders })
}

// Verify HMAC-SHA256 token for protected derivatives and anti-scraping gateway security.
async function verifyGatewayToken(key, token, exp, secret) {
  if (!token || !secret || !exp || !/^\d+$/.test(String(exp))) return false
  const expiresAt = Number.parseInt(String(exp), 10)
  if (!Number.isSafeInteger(expiresAt) || Math.floor(Date.now() / 1000) > expiresAt) {
    return false
  }

  const payload = `${key}:${expiresAt}`
  const encoder = new TextEncoder()
  const keyData = encoder.encode(secret)
  const data = encoder.encode(payload)

  try {
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      keyData,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"]
    )

    let sigBytes
    if (/^[0-9a-fA-F]{64}$/.test(token)) {
      sigBytes = new Uint8Array(token.match(/.{1,2}/g).map((b) => Number.parseInt(b, 16)))
    } else {
      const base64 = token.replace(/-/g, "+").replace(/_/g, "/")
      const bin = atob(base64)
      sigBytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) {
        sigBytes[i] = bin.charCodeAt(i)
      }
    }

    return await crypto.subtle.verify("HMAC", cryptoKey, sigBytes, data)
  } catch {
    return false
  }
}

// Validate and answer an exact-origin CORS preflight request.
function handleOptions(request, allowedOrigin, env) {
  const requestOrigin = request.headers.get("Origin")
  const requestedMethod = request.headers.get("Access-Control-Request-Method")?.toUpperCase()

  if (!requestOrigin || !requestedMethod) {
    return errorResponse("Invalid CORS preflight.", 400, allowedOrigin, {}, requestOrigin, env)
  }

  if (!isOriginAllowed(requestOrigin, allowedOrigin, env)) {
    return errorResponse("Origin not allowed.", 403, allowedOrigin, {}, requestOrigin, env)
  }

  if (!READ_METHODS.includes(requestedMethod)) {
    return errorResponse("Method not allowed.", 405, allowedOrigin, { Allow: ALLOW_METHODS }, requestOrigin, env)
  }

  const allowedHeaderNames = new Set(ALLOW_HEADERS.toLowerCase().split(", "))
  const requestedHeaders = (request.headers.get("Access-Control-Request-Headers") || "")
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean)

  if (requestedHeaders.some((name) => !allowedHeaderNames.has(name))) {
    return errorResponse("Request headers not allowed.", 403, allowedOrigin, {}, requestOrigin, env)
  }

  const headers = buildBaseHeaders(allowedOrigin, requestOrigin, env)
  headers.set("Access-Control-Max-Age", "86400")
  headers.set("Cache-Control", "no-store")
  return new Response(null, { status: 204, headers })
}

// Serve object metadata for HEAD while reusing a cached GET response when available.
async function serveHead(request, env, key, allowedOrigin) {
  const requestOrigin = request.headers.get("Origin")
  const tokenRequired = Boolean(env.MEDIA_GATEWAY_SECRET && env.REQUIRE_SIGNED_TOKEN !== "false")
  const cacheRequest = buildCacheRequest(request.url, key)
  const cached = !tokenRequired ? await caches.default.match(cacheRequest) : null

  if (cached) {
    const uploaded = cached.headers.get("Last-Modified")
    const cachedObject = {
      httpEtag: cached.headers.get("ETag") || "",
      uploaded: uploaded ? new Date(uploaded) : new Date(0),
    }
    const status = getHeadPreconditionStatus(request, cachedObject)
    return status ? conditionalResponse(status, cached.headers) : new Response(null, {
      status: cached.status,
      headers: cached.headers,
    })
  }

  let object = await env.MEDIA_BUCKET.head(key)
  if (!object && env.VIDEO_BUCKET) {
    object = await env.VIDEO_BUCKET.head(key)
  }
  if (!object) return errorResponse("Not found.", 404, allowedOrigin, {}, requestOrigin, env)

  const headers = buildObjectHeaders(object, allowedOrigin, requestOrigin, env)
  const status = getHeadPreconditionStatus(request, object)
  return status ? conditionalResponse(status, headers) : new Response(null, { status: 200, headers })
}

// Stream a public derivative or video from R2 and populate the Cloudflare edge cache for plain GETs.
async function serveGet(request, env, context, key, allowedOrigin) {
  const requestOrigin = request.headers.get("Origin")
  const conditional = isConditionalRequest(request)
  const isRange = request.headers.has("range")
  const tokenRequired = Boolean(env.MEDIA_GATEWAY_SECRET && env.REQUIRE_SIGNED_TOKEN !== "false")
  const cacheRequest = buildCacheRequest(request.url, key)

  if (!conditional && !isRange && !tokenRequired) {
    const cached = await caches.default.match(cacheRequest)
    if (cached) return cached
  }

  const getOptions = {
    onlyIf: request.headers,
  }
  if (isRange) {
    getOptions.range = request.headers
  }

  let object = await env.MEDIA_BUCKET.get(key, getOptions)
  if (!object && env.VIDEO_BUCKET) {
    object = await env.VIDEO_BUCKET.get(key, getOptions)
  }

  if (!object) return errorResponse("Not found.", 404, allowedOrigin, {}, requestOrigin, env)

  const headers = buildObjectHeaders(object, allowedOrigin, requestOrigin, env)
  if (tokenRequired) {
    headers.set("Cache-Control", "private, no-store")
  }
  if (!("body" in object)) {
    return conditionalResponse(getHeadPreconditionStatus(request, object) ?? 412, headers)
  }

  const status = isRange && "range" in object && object.range ? 206 : 200
  const response = new Response(object.body, { status, headers })

  if (!conditional && !isRange && status === 200 && !tokenRequired) {
    context.waitUntil(caches.default.put(cacheRequest, response.clone()))
  }

  return response
}

const mediaGateway = {
  // Validate the request and expose only preview or thumbnail objects from private R2.
  async fetch(request, env, context) {
    const allowedOrigin = resolveAllowedOrigin(env.APP_URL)
    if (!allowedOrigin) {
      return new Response("Media gateway is not configured.", {
        status: 500,
        headers: {
          "Cache-Control": "no-store",
          "Content-Type": "text/plain; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
        },
      })
    }

    const key = parseObjectKey(new URL(request.url))
    if (key === null) return errorResponse("Invalid object key.", 400, allowedOrigin)

    // An allowlist makes protected and unknown prefixes indistinguishable and blocks legacy originals.
    if (!isPublicObjectKey(key)) {
      return errorResponse("Not found.", 404, allowedOrigin)
    }

    if (request.method === "OPTIONS") {
      return handleOptions(request, allowedOrigin, env)
    }

    if (!READ_METHODS.includes(request.method)) {
      return errorResponse("Method not allowed.", 405, allowedOrigin, { Allow: ALLOW_METHODS }, undefined, env)
    }

    if (!isRequestOriginAllowed(request, allowedOrigin, env)) {
      return errorResponse("Origin not allowed.", 403, allowedOrigin, {}, undefined, env)
    }

    const referer = request.headers.get("Referer")
    if (referer && !isRefererAllowed(referer, allowedOrigin, env)) {
      return errorResponse("Hotlinking forbidden.", 403, allowedOrigin, {}, undefined, env)
    }

    if (!env.MEDIA_BUCKET) {
      return errorResponse("Media bucket is not configured.", 500, allowedOrigin, {}, undefined, env)
    }

    const secret = env.MEDIA_GATEWAY_SECRET
    if (secret) {
      const url = new URL(request.url)
      const token = url.searchParams.get("token") || url.searchParams.get("sig")
      const exp = url.searchParams.get("exp")

      if (token) {
        const isValid = await verifyGatewayToken(key, token, exp, secret)
        if (!isValid) {
          return errorResponse("Invalid or expired media token.", 403, allowedOrigin, {}, undefined, env)
        }
      } else if (env.REQUIRE_SIGNED_TOKEN !== "false") {
        return errorResponse("Signed media token required.", 401, allowedOrigin, {}, undefined, env)
      }
    }

    try {
      return request.method === "HEAD"
        ? await serveHead(request, env, key, allowedOrigin)
        : await serveGet(request, env, context, key, allowedOrigin)
    } catch (error) {
      console.error("R2 media read failed.", error instanceof Error ? error.message : "Unknown error")
      return errorResponse("Media is temporarily unavailable.", 502, allowedOrigin)
    }
  },
}

export { isPublicObjectKey }
export default mediaGateway
