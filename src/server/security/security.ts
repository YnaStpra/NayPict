import type { Context, Next } from "hono";
import { deleteCookie } from "hono/cookie";
import { TOKEN_COOKIE_NAME } from "@/server/const/global";
import { AUTH_CACHE_KEY } from "@/server/const/cache";
import BizError from "@/server/error/biz-error";
import { getLoginInfo } from "@/lib/cookie";
import {
  getUserId,
  setSessionUuid,
  setUserId,
} from "@/server/security/context";
import { cache } from "@/server/infra/cache";
import { type AuthInfo } from "@/server/entity/vo/auth";
import { UserStatusEnum, UserTypeEnum } from "@/server/enums/user-enum";
import { userService } from "@/server/service/user-service";
import { sessionService } from "@/server/service/session-service";
import { getClientIp } from "@/server/lib/ip";
import { totpService } from "@/server/service/totp-service";
import { webauthnService } from "@/server/service/webauthn-service";
import {
  isAdminMfaEnrollmentPath,
  isAdminMfaEnforcementEnabled,
} from "@/server/security/admin-mfa-policy";

// This module provides global interface authentication middleware.

const SYSTEM_PATHS = [
  "/setting",
  "/security/audit",
  "/user/sudo",
  "/user/list",
  "/user/add",
  "/user/set",
  "/user/toggleStatus",
  "/user/delete",
  "/storage",
  "/photo/rotate",
  "/photo/setVisibility",
  "/photo/setAllowDownload",
  "/photo/batchEdit",
  "/photo/recycle",
  "/photo/restore",
  "/photo/delete",
  "/photo/clear",
  "/photo/download",
  "/photo/download-url",
  "/photo/duplicates",
  "/photo/add",
  "/photo/addVideo",
  "/photo/addDirect",
  "/photo/exists",
  "/photo/presignedUploadUrl",
  "/photo/presignedPhotoUploadUrls",
  "/photo/multipart/initiate",
  "/photo/multipart/partUrl",
  "/photo/multipart/complete",
  "/photo/multipart/abort",
  "/photo/inventory/stats",
  "/album/add",
  "/album/setCover",
  "/album/coverCandidates",
  "/album/addPhoto",
  "/album/removePhoto",
  "/album/togglePinPhoto",
  "/album/setName",
  "/album/reorder",
  "/album/archive",
  "/album/unarchive",
  "/album/delete",
  "/album/trash",
  "/photo/comment/admin",
  "/photo/comment/reply",
  "/photo/comment/delete",
  "/photo/comment/heart",
  "/photo/comment/pin",
  "/photo/untagged",
  "/photos/untagged",
  "/admin/insights",
  "/insights",
  "/analytics/overview",
  "/analytics/sessions",
  "/analytics/reset",
  "/backup",
  "/totp",
  "/webauthn/credentials",
  "/webauthn/register",
  "/webauthn/credential",
];

const PUBLIC_API_PATHS = [
  "/health",
  "/cron",
  "/login",
  "/logout",
  "/photo/list",
  "/photo/landing",
  "/photo/randomIdList",
  "/photo/map/list",
  "/photo/takenDateList",
  "/photo/onThisDay",
  "/album/list",
  "/storage/select",
  "/media",
  "/photos/map",
  "/photo/comment/list",
  "/photo/comment/add",
  "/photo/reactions",
  "/photo/reaction",
  "/photo/view",
  "/photo/share",
  "/location",
  "/csp-report",
  "/sync",
  "/setting/public",
  "/webauthn/login",
  "/analytics/session/init",
  "/analytics/session/ping",
  "/analytics/session/location",
  "/analytics/media/track",
  "/telemetry/session/init",
  "/telemetry/session/ping",
  "/telemetry/session/location",
  "/telemetry/media/track",
  "/user/avatar",
];

// Determine whether the current path hits the specified interface or its subpath.
function isPathMatched(path: string, target: string) {
  return path === target || path.startsWith(`${target}/`);
}

// Determine whether the current interface belongs to the public browsing interface.
function isPublicApiPath(path: string) {
  if (path === "/photos/untagged" || path.startsWith("/photos/untagged/")) {
    return false;
  }
  // Match explicit public photo interaction routes: /photos/:id/comments, /photos/:id/view, /photos/:id/share
  if (/^\/photos\/[^/]+\/(comments|view|share)(\/.*)?$/.test(path)) {
    return true;
  }
  return PUBLIC_API_PATHS.some((target) => isPathMatched(path, target));
}

// Determine whether the current interface belongs to the system management interface.
function isSystemPath(path: string) {
  return SYSTEM_PATHS.some((target) => isPathMatched(path, target));
}

// Clear login related Cookie.
export function clearLoginCookies(c: Context) {
  deleteCookie(c, TOKEN_COOKIE_NAME, {
    path: "/",
    secure: process.env.NODE_ENV === "production",
  });
  deleteCookie(c, "naypict_session", { path: "/" });
  if (TOKEN_COOKIE_NAME !== "token") {
    deleteCookie(c, "token", { path: "/" });
  }
}

// Validate session cookie against JWT signature, tokenVersion, active session UUIDs, and account status.
async function resolveValidatedAuth(rawCookie: string | null): Promise<{
  authInfo: AuthInfo | null;
  uuid: string | null;
  userDisabled: boolean;
  hasToken: boolean;
}> {
  const { userId, uuid, tokenVersion } = await getLoginInfo(rawCookie);

  if (!userId || !uuid) {
    return { authInfo: null, uuid: null, userDisabled: false, hasToken: false };
  }

  const { authInfo, userDisabled } =
    await sessionService.resolveValidatedSession(userId, uuid, tokenVersion, {
      idleTimeoutMs:
        Number(process.env.SESSION_IDLE_TIMEOUT_MS) || 24 * 60 * 60 * 1000,
      loadUser: (id) => userService.getById(id),
    });

  return { authInfo, uuid, userDisabled, hasToken: true };
}

// Verify whether the current request belongs to an active, unrevoked Admin session.
async function checkIsAdmin(c: Context): Promise<boolean> {
  try {
    const rawCookie = c.req.header("cookie") ?? null;
    if (rawCookie) {
      const { authInfo } = await resolveValidatedAuth(rawCookie);
      return Boolean(
        authInfo &&
        authInfo.status !== UserStatusEnum.DISABLE &&
        authInfo.type === UserTypeEnum.ADMIN,
      );
    }

    const currentUserId = getUserId();
    if (!currentUserId) return false;

    const authInfo = await cache.get<AuthInfo>(AUTH_CACHE_KEY + currentUserId);
    if (authInfo) {
      return (
        authInfo.status !== UserStatusEnum.DISABLE &&
        authInfo.type === UserTypeEnum.ADMIN
      );
    }

    const user = await userService.getById(currentUserId);
    return Boolean(
      user &&
      user.status !== UserStatusEnum.DISABLE &&
      user.type === UserTypeEnum.ADMIN,
    );
  } catch {
    return false;
  }
}

// Verify login information and session uuid, Write context after passing; Direct release via public path.
async function security(c: Context, next: Next) {
  const path =
    c.req.path.replace(/^\/api(?=\/|$)/, "").replace(/\/{2,}/g, "/") || "/";

  const { authInfo, uuid, userDisabled, hasToken } = await resolveValidatedAuth(
    c.req.header("cookie") ?? null,
  );

  if (!hasToken) {
    if (isPublicApiPath(path)) {
      return next();
    }
    clearLoginCookies(c);
    throw new BizError("auth.failed", 401);
  }

  if (userDisabled) {
    clearLoginCookies(c);
    throw new BizError("auth.userDisabled", 401);
  }

  if (!authInfo || !uuid) {
    clearLoginCookies(c);
    throw new BizError("auth.failed", 401);
  }

  if (
    isSystemPath(path) &&
    !isPublicApiPath(path) &&
    authInfo.type === UserTypeEnum.NORMAL
  ) {
    throw new BizError("auth.forbidden", 403);
  }

  if (
    authInfo.type === UserTypeEnum.ADMIN &&
    isAdminMfaEnforcementEnabled() &&
    isSystemPath(path) &&
    !isPublicApiPath(path) &&
    !isAdminMfaEnrollmentPath(path)
  ) {
    const [totpStatus, hasPasskey] = await Promise.all([
      totpService.getTotpStatus(authInfo.userId),
      webauthnService.hasCredentials(authInfo.userId),
    ]);
    if (!totpStatus.enabled && !hasPasskey) {
      throw new BizError("auth.forbidden", 403);
    }
  }

  setUserId(authInfo.userId);
  setSessionUuid(uuid);

  // Refresh active session timestamp in background
  const clientIp = getClientIp(c);
  sessionService
    .touchSession(
      authInfo.userId,
      uuid,
      clientIp,
      c.req.header("user-agent") || "",
    )
    .catch(() => {});

  return next();
}

export { SYSTEM_PATHS, isSystemPath, security, checkIsAdmin };
