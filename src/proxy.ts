import { randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { TOKEN_COOKIE_NAME } from "@/server/const/global";
import { getLoginInfo } from "@/lib/cookie";
import { UserTypeEnum } from "@/server/enums/user-enum";
import { type AuthInfo } from "@/server/entity/vo/auth";
import { sessionService } from "@/server/service/session-service";
import { createContentSecurityPolicy } from "@/server/security/content-security-policy";

// This module proxy page routing, Jump to login page when not logged in.

const SYSTEM_PATHS = [
  "/settings",
  "/storage",
  "/archive",
  "/comments",
  "/duplicates",
  "/admin",
  "/trash",
  "/insights",
  "/analytics",
];
const PUBLIC_FILE_REG = /\.(?:png|jpg|jpeg|gif|webp|svg|ico)$/i;

// Determine whether the current path allows unlogged access.
function isPublicPath(pathname: string) {
  return (
    pathname === "/" ||
    pathname.startsWith("/photos") ||
    pathname.startsWith("/albums") ||
    pathname.startsWith("/map") ||
    pathname.startsWith("/photo") ||
    pathname.startsWith("/login") ||
    pathname.startsWith("/api") ||
    pathname.startsWith("/media") ||
    pathname === "/storage/select" ||
    pathname.startsWith("/storage/select") ||
    pathname.startsWith("/_next") ||
    pathname === "/favicon.ico" ||
    pathname === "/robots.txt" ||
    pathname === "/manifest.webmanifest" ||
    pathname === "/sw.js" ||
    pathname.startsWith("/scripts/") ||
    pathname.startsWith("/worklets/") ||
    PUBLIC_FILE_REG.test(pathname)
  );
}

// Determine whether the current path hits the specified page or its subpages.
function isPathMatched(pathname: string, path: string) {
  return pathname === path || pathname.startsWith(`${path}/`);
}

// Determine whether the current path belongs to the system settings page.
function isSystemPath(pathname: string) {
  return SYSTEM_PATHS.some((path) => isPathMatched(pathname, path));
}

// Clear login related Cookie, and return the incoming response.
function clearLoginCookies(response: NextResponse) {
  response.cookies.set(TOKEN_COOKIE_NAME, "", {
    path: "/",
    maxAge: 0,
    secure: process.env.NODE_ENV === "production",
  });

  if (TOKEN_COOKIE_NAME !== "token") {
    response.cookies.set("token", "", {
      path: "/",
      maxAge: 0,
    });
  }

  // Synchronize client-readable session state cookie
  response.cookies.set("naypict_session", "", {
    path: "/",
    maxAge: 0,
  });

  return response;
}

// Safely build login redirect response, stripping query parameters and enforcing canonical host in production
function safeLoginRedirect(req: NextRequest): NextResponse {
  const loginUrl = req.nextUrl.clone();
  loginUrl.pathname = "/login";
  loginUrl.search = "";

  const configuredAppUrl =
    process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL;
  if (configuredAppUrl && process.env.NODE_ENV === "production") {
    try {
      const parsed = new URL(configuredAppUrl);
      loginUrl.protocol = parsed.protocol;
      loginUrl.host = parsed.host;
    } catch {}
  }

  return clearLoginCookies(NextResponse.redirect(loginUrl));
}

// Agent is not logged in to access the page, API and media resources are handed over to their respective backends for processing..
export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // 1. Instant zero-overhead bypass for Next.js internal chunks, static assets, media gateway, and PWA manifest
  if (
    pathname.startsWith("/_next") ||
    pathname.startsWith("/media") ||
    pathname === "/favicon.ico" ||
    pathname === "/robots.txt" ||
    pathname === "/manifest.webmanifest" ||
    pathname === "/sw.js" ||
    pathname.startsWith("/scripts/") ||
    pathname.startsWith("/worklets/") ||
    PUBLIC_FILE_REG.test(pathname)
  ) {
    return NextResponse.next();
  }

  // 2. Instant bypass for API routes: Hono backend handles its own CSRF, context, and security authentication
  if (pathname.startsWith("/api")) {
    return NextResponse.next();
  }

  const nonce = randomBytes(16).toString("base64");
  const mediaGatewayUrl =
    process.env.NEXT_PUBLIC_MEDIA_GATEWAY_URL ||
    process.env.R2_MEDIA_GATEWAY_URL;
  const externalOrigins = (process.env.CSP_EXTERNAL_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  const contentSecurityPolicy = createContentSecurityPolicy({
    nonce,
    mediaGatewayUrl,
    externalOrigins,
    isDevelopment: process.env.NODE_ENV !== "production",
  });
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", contentSecurityPolicy);
  const continueWithCspReport = () => {
    const response = NextResponse.next({
      request: { headers: requestHeaders },
    });
    response.headers.set(
      "Content-Security-Policy-Report-Only",
      contentSecurityPolicy,
    );
    return response;
  };

  const cookie = req.headers.get("cookie");
  let userId: string | null = null;
  let uuid: string | null = null;
  let tokenVersion = 1;

  try {
    const loginInfo = await getLoginInfo(cookie);
    userId = loginInfo.userId;
    uuid = loginInfo.uuid;
    tokenVersion = loginInfo.tokenVersion;
  } catch (err) {
    console.error("Proxy getLoginInfo error:", err);
  }

  if (!userId || !uuid) {
    if (isPublicPath(pathname)) {
      const hasTokenCookie = Boolean(
        cookie &&
        (cookie.includes(TOKEN_COOKIE_NAME) || cookie.includes("token")),
      );
      return hasTokenCookie
        ? clearLoginCookies(continueWithCspReport())
        : continueWithCspReport();
    }

    return safeLoginRedirect(req);
  }

  // Confirm current session from cache/DB without evicting sibling device sessions.
  let authInfo: AuthInfo | null = null;
  try {
    const isPublic = isPublicPath(pathname);
    const resolved = await sessionService.resolveValidatedSession(
      userId,
      uuid,
      tokenVersion,
      {
        skipDbFallback: isPublic,
      },
    );
    authInfo = resolved.authInfo;

    if (!authInfo && isPublic && !resolved.userDisabled) {
      void sessionService
        .resolveValidatedSession(userId, uuid, tokenVersion)
        .catch(() => {});
      return continueWithCspReport();
    }
  } catch (err) {
    console.error("Proxy session resolution error:", err);
  }

  if (!authInfo) {
    if (isPublicPath(pathname)) {
      return clearLoginCookies(NextResponse.next());
    }

    return safeLoginRedirect(req);
  }

  if (isSystemPath(pathname)) {
    if (authInfo.type !== UserTypeEnum.ADMIN) {
      const notFoundUrl = req.nextUrl.clone();
      notFoundUrl.pathname = "/_not-found";

      const response = NextResponse.rewrite(notFoundUrl, {
        request: { headers: requestHeaders },
        status: 404,
      });
      response.headers.set(
        "Content-Security-Policy-Report-Only",
        contentSecurityPolicy,
      );
      return response;
    }

    const res = continueWithCspReport();
    res.headers.set("Cache-Control", "no-store, private, max-age=0");
    res.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
    res.headers.set("X-Frame-Options", "DENY");
    return res;
  }

  return continueWithCspReport();
}

export const config = {
  matcher: [
    "/((?!api|media|_next/static|_next/image|favicon.ico|robots.txt|manifest\\.webmanifest|sw\\.js|scripts/|worklets/|.*\\.(?:png|jpg|jpeg|gif|webp|svg|ico)$).*)",
  ],
};
