import type { Context, Next } from 'hono';
import { deleteCookie } from 'hono/cookie';
import { TOKEN_COOKIE_NAME } from '@/server/const/global';
import { AUTH_CACHE_KEY } from '@/server/const/cache';
import BizError from '@/server/error/biz-error';
import { getLoginInfo } from '@/lib/cookie';
import { getUserId, setUserId } from '@/server/security/context';
import { cache } from '@/server/infra/cache';
import { type AuthInfo } from '@/server/entity/vo/auth';
import { UserStatusEnum, UserTypeEnum } from '@/server/enums/user-enum';
import { userService } from '@/server/service/user-service';
import { sessionService } from '@/server/service/session-service';
import { getClientIp } from '@/server/lib/ip';

// This module provides global interface authentication middleware.

const SYSTEM_PATHS = [
  '/setting',
  '/security/audit',
  '/user/sudo',
  '/user/list',
  '/user/add',
  '/user/set',
  '/user/toggleStatus',
  '/user/delete',
  '/storage',
  '/photo/rotate',
  '/photo/setVisibility',
  '/photo/setAllowDownload',
  '/photo/batchEdit',
  '/photo/recycle',
  '/photo/restore',
  '/photo/delete',
  '/photo/clear',
  '/photo/download',
  '/photo/duplicates',
  '/photo/add',
  '/photo/addVideo',
  '/photo/addDirect',
  '/photo/exists',
  '/photo/presignedUploadUrl',
  '/photo/presignedPhotoUploadUrls',
  '/photo/multipart/initiate',
  '/photo/multipart/partUrl',
  '/photo/multipart/complete',
  '/photo/multipart/abort',
  '/photo/inventory/stats',
  '/album/add',
  '/album/setCover',
  '/album/coverCandidates',
  '/album/addPhoto',
  '/album/removePhoto',
  '/album/togglePinPhoto',
  '/album/setName',
  '/album/reorder',
  '/album/archive',
  '/album/unarchive',
  '/album/delete',
  '/album/trash',
  '/photo/comment/admin',
  '/photo/comment/reply',
  '/photo/comment/delete',
  '/photo/comment/heart',
  '/photo/comment/pin',
  '/photo/untagged',
  '/photos/untagged',
  '/admin/insights',
  '/insights',
  '/analytics/overview',
  '/analytics/sessions',
  '/analytics/reset',
  '/backup',
  '/totp',
  '/webauthn/credentials',
  '/webauthn/register',
  '/webauthn/credential',
];

const PUBLIC_API_PATHS = [
  '/health',
  '/cron',
  '/login',
  '/logout',
  '/photo/list',
  '/photo/landing',
  '/photo/randomIdList',
  '/photo/map/list',
  '/photo/takenDateList',
  '/photo/onThisDay',
  '/album/list',
  '/storage/select',
  '/media',
  '/photos/map',
  '/photo/comment/list',
  '/photo/comment/add',
  '/photo/reactions',
  '/photo/reaction',
  '/photo/view',
  '/photo/share',
  '/location',
  '/csp-report',
  '/sync',
  '/setting/public',
  '/webauthn/login',
  '/analytics/session/init',
  '/analytics/session/ping',
  '/analytics/session/location',
  '/analytics/media/track',
  '/telemetry/session/init',
  '/telemetry/session/ping',
  '/telemetry/session/location',
  '/telemetry/media/track',
  '/user/avatar'
];


// Determine whether the current path hits the specified interface or its subpath.
function isPathMatched(path: string, target: string) {
  return path === target || path.startsWith(`${target}/`);
}

// Determine whether the current interface belongs to the public browsing interface.
function isPublicApiPath(path: string) {
  if (path === '/photos/untagged' || path.startsWith('/photos/untagged/')) {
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
    path: '/',
    secure: process.env.NODE_ENV === 'production',
  });
  deleteCookie(c, 'naypict_session', { path: '/' });
  if (TOKEN_COOKIE_NAME !== 'token') {
    deleteCookie(c, 'token', { path: '/' });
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

  // Read login information from cache, and fallback to DB for serverless lambda instances.
  let authInfo = await cache.get<AuthInfo>(AUTH_CACHE_KEY + userId);

  if (!authInfo) {
    const user = await userService.getById(userId);
    if (user) {
      // Security: Reject disabled user accounts immediately
      if (user.status === UserStatusEnum.DISABLE) {
        return { authInfo: null, uuid, userDisabled: true, hasToken: true };
      }

      // Security: Authoritative tokenVersion check from DB to prevent resurrection of invalidated tokens on cache cold-starts
      const dbTokenVersion = user.tokenVersion ?? 1;
      if (dbTokenVersion !== tokenVersion) {
        return { authInfo: null, uuid, userDisabled: false, hasToken: true };
      }

      // Check persistent revoked UUIDs from database to prevent session resurrection
      const revokedUuids = await sessionService.getRevokedUuids(userId);
      if (revokedUuids.includes(uuid)) {
        return { authInfo: null, uuid, userDisabled: false, hasToken: true };
      }

      authInfo = {
        userId: user.userId,
        username: user.username,
        avatar: user.avatar,
        type: user.type,
        status: user.status,
        tokenVersion: dbTokenVersion,
        uuidList: [uuid],
      };
      await cache.set(AUTH_CACHE_KEY + userId, authInfo);
    }
  }

  const cachedTokenVersion = authInfo?.tokenVersion ?? 1;
  if (
    !authInfo
    || authInfo.status === UserStatusEnum.DISABLE
    || cachedTokenVersion !== tokenVersion
    || !authInfo.uuidList.includes(uuid)
  ) {
    return {
      authInfo: null,
      uuid,
      userDisabled: authInfo?.status === UserStatusEnum.DISABLE,
      hasToken: true,
    };
  }

  // Verify session inactivity timeout (idle timeout defense, default 24 hours)
  const SESSION_IDLE_TIMEOUT_MS = Number(process.env.SESSION_IDLE_TIMEOUT_MS) || (24 * 60 * 60 * 1000);
  if (authInfo.sessions && authInfo.sessions.length > 0) {
    const activeSession = authInfo.sessions.find((s) => s.uuid === uuid);
    if (activeSession?.lastActive && (Date.now() - activeSession.lastActive > SESSION_IDLE_TIMEOUT_MS)) {
      sessionService.revokeSession(authInfo.userId, uuid).catch(() => {});
      return { authInfo: null, uuid, userDisabled: false, hasToken: true };
    }
  }

  return { authInfo, uuid, userDisabled: false, hasToken: true };
}

// Verify whether the current request belongs to an active, unrevoked Admin session.
async function checkIsAdmin(c: Context): Promise<boolean> {
  try {
    const rawCookie = c.req.header('cookie') ?? null;
    if (rawCookie) {
      const { authInfo } = await resolveValidatedAuth(rawCookie);
      return Boolean(authInfo && authInfo.status !== UserStatusEnum.DISABLE && authInfo.type === UserTypeEnum.ADMIN);
    }

    const currentUserId = getUserId();
    if (!currentUserId) return false;

    const authInfo = await cache.get<AuthInfo>(AUTH_CACHE_KEY + currentUserId);
    if (authInfo) {
      return authInfo.status !== UserStatusEnum.DISABLE && authInfo.type === UserTypeEnum.ADMIN;
    }

    const user = await userService.getById(currentUserId);
    return Boolean(user && user.status !== UserStatusEnum.DISABLE && user.type === UserTypeEnum.ADMIN);
  } catch {
    return false;
  }
}

// Verify login information and session uuid, Write context after passing; Direct release via public path.
async function security(c: Context, next: Next) {

  const path = c.req.path.replace(/^\/api/, '');

  const { authInfo, uuid, userDisabled, hasToken } = await resolveValidatedAuth(c.req.header('cookie') ?? null);

  if (!hasToken) {
    if (isPublicApiPath(path)) {
      return next();
    }
    clearLoginCookies(c);
    throw new BizError('auth.failed', 401);
  }

  if (userDisabled) {
    clearLoginCookies(c);
    throw new BizError('auth.userDisabled', 401);
  }

  if (!authInfo || !uuid) {
    clearLoginCookies(c);
    throw new BizError('auth.failed', 401);
  }

  if (isSystemPath(path) && !isPublicApiPath(path) && authInfo.type === UserTypeEnum.NORMAL) {
    throw new BizError('auth.forbidden', 403);
  }

  setUserId(authInfo.userId);

  // Refresh active session timestamp in background
  const clientIp = getClientIp(c);
  sessionService.touchSession(authInfo.userId, uuid, clientIp).catch(() => {});

  return next();
}

export { SYSTEM_PATHS, isSystemPath, security, checkIsAdmin };
