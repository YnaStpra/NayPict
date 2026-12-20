import { eq } from "drizzle-orm";
import { userTab } from "@/server/entity/user";
import { settingTab } from "@/server/entity/setting";
import { orm } from "@/server/infra/db";
import { cache } from "@/server/infra/cache";
import { AUTH_CACHE_KEY } from "@/server/const/cache";
import { AUTH_CACHE_TTL } from "@/server/const/global";
import { type AuthInfo, type SessionMeta } from "@/server/entity/vo/auth";
import { type ActiveSessionVo } from "@/server/entity/vo/session";
import { UserStatusEnum } from "@/server/enums/user-enum";
import { parseUserAgent } from "@/server/lib/user-agent";

// This module manages user sessions, device activity tracking, and multi-device revocation.

async function sendSessionAnomalyAlert(
  userId: string,
  username: string,
  ip?: string,
  userAgent?: string,
): Promise<void> {
  if (!process.env.SECURITY_ALERT_WEBHOOK_URL) return;
  const { sendSecurityAlertWebhook } =
    await import("@/server/lib/security-alert");
  await sendSecurityAlertWebhook({
    action: "SESSION_ANOMALY",
    username,
    userId,
    clientIp: ip || "unknown",
    ipSubnet: ip && ip !== "unknown" ? ip : "unknown",
    userAgent: userAgent || "unknown",
    method: "password",
  });
}

const sessionService = {
  // Read the current persisted token version for a user.
  async getTokenVersion(userId: string): Promise<number | null> {
    const [user] = await orm
      .select({ tokenVersion: userTab.tokenVersion })
      .from(userTab)
      .where(eq(userTab.userId, userId))
      .limit(1);

    return user?.tokenVersion ?? null;
  },

  // Read persistent list of revoked session UUIDs for a user to prevent resurrection on cache cold-starts.
  async getRevokedUuids(userId: string): Promise<string[]> {
    try {
      const revokedKey = `revoked_uuids_${userId}`;
      const [row] = await orm
        .select()
        .from(settingTab)
        .where(eq(settingTab.key, revokedKey))
        .limit(1);
      if (row?.value) {
        return JSON.parse(row.value) as string[];
      }
    } catch {}
    return [];
  },

  // Persist revoked session UUIDs to database storage.
  async persistRevokedUuids(userId: string, uuids: string[]): Promise<void> {
    try {
      const revokedKey = `revoked_uuids_${userId}`;
      const val = JSON.stringify(uuids.slice(-100));
      await orm
        .insert(settingTab)
        .values({ key: revokedKey, value: val })
        .onConflictDoUpdate({
          target: settingTab.key,
          set: { value: val },
        });
    } catch (err) {
      console.warn("[SESSION] Failed to persist revoked UUIDs:", err);
    }
  },

  // Query all active device sessions for a user, highlighting the current caller session.
  async listActiveSessions(
    userId: string,
    currentUuid?: string,
  ): Promise<ActiveSessionVo[]> {
    const authInfo = await cache.get<AuthInfo>(AUTH_CACHE_KEY + userId);
    if (!authInfo || !authInfo.uuidList || authInfo.uuidList.length === 0) {
      return [];
    }

    const sessionsMap = new Map<string, SessionMeta>();
    if (authInfo.sessions) {
      for (const s of authInfo.sessions) {
        sessionsMap.set(s.uuid, s);
      }
    }

    // Map each valid UUID in uuidList to an ActiveSessionVo
    return authInfo.uuidList
      .map((uuid) => {
        const meta = sessionsMap.get(uuid);
        const isCurrent = uuid === currentUuid;

        if (meta) {
          return {
            uuid: meta.uuid,
            ip: meta.ip,
            userAgent: meta.userAgent,
            deviceLabel: meta.deviceLabel,
            deviceType: meta.deviceType,
            createdAt: meta.createdAt,
            lastActive: meta.lastActive,
            isCurrent,
          };
        }

        // Fallback for legacy UUIDs without full metadata
        const fallbackUa = parseUserAgent(null);
        return {
          uuid,
          ip: "Unknown IP",
          userAgent: "Web Browser",
          deviceLabel: isCurrent ? "This Device (Active)" : fallbackUa.label,
          deviceType: fallbackUa.deviceType,
          createdAt: Date.now(),
          lastActive: Date.now(),
          isCurrent,
        };
      })
      .sort((a, b) => (b.isCurrent ? 1 : 0) - (a.isCurrent ? 1 : 0));
  },

  // Revoke a specific active device session by its UUID and persist to DB.
  async revokeSession(userId: string, targetUuid: string): Promise<boolean> {
    // Persist revoked UUID to database storage FIRST to prevent concurrent touchSession resurrection
    const currentRevoked = await this.getRevokedUuids(userId);
    if (!currentRevoked.includes(targetUuid)) {
      await this.persistRevokedUuids(userId, [...currentRevoked, targetUuid]);
    }

    const authInfo = await cache.get<AuthInfo>(AUTH_CACHE_KEY + userId);
    if (authInfo) {
      const updatedUuidList = authInfo.uuidList.filter(
        (id) => id !== targetUuid,
      );
      const updatedSessions = (authInfo.sessions || []).filter(
        (s) => s.uuid !== targetUuid,
      );

      if (!updatedUuidList.length) {
        await cache.delete(AUTH_CACHE_KEY + userId);
      } else {
        const updatedAuthInfo: AuthInfo = {
          ...authInfo,
          uuidList: updatedUuidList,
          sessions: updatedSessions,
        };
        await cache.set(AUTH_CACHE_KEY + userId, updatedAuthInfo, {
          ttl: AUTH_CACHE_TTL,
        });
      }
    }

    return true;
  },

  // Revoke all other device sessions except the caller's current session.
  async revokeOtherSessions(
    userId: string,
    currentUuid: string,
  ): Promise<boolean> {
    const authInfo = await cache.get<AuthInfo>(AUTH_CACHE_KEY + userId);
    if (!authInfo) {
      return false;
    }

    const otherUuids = authInfo.uuidList.filter((id) => id !== currentUuid);
    const updatedUuidList = authInfo.uuidList.filter(
      (id) => id === currentUuid,
    );
    const updatedSessions = (authInfo.sessions || []).filter(
      (s) => s.uuid === currentUuid,
    );

    // Persist revoked UUIDs before updating shared auth cache
    const currentRevoked = await this.getRevokedUuids(userId);
    await this.persistRevokedUuids(
      userId,
      Array.from(new Set([...currentRevoked, ...otherUuids])),
    );

    const updatedAuthInfo: AuthInfo = {
      ...authInfo,
      uuidList: updatedUuidList,
      sessions: updatedSessions,
    };

    await cache.set(AUTH_CACHE_KEY + userId, updatedAuthInfo, {
      ttl: AUTH_CACHE_TTL,
    });

    return true;
  },

  // Revoke all active device sessions for a user and persist to DB.
  async revokeAllSessions(userId: string): Promise<boolean> {
    const authInfo = await cache.get<AuthInfo>(AUTH_CACHE_KEY + userId);
    const existingUuids = authInfo?.uuidList || [];
    const currentRevoked = await this.getRevokedUuids(userId);
    await this.persistRevokedUuids(
      userId,
      Array.from(new Set([...currentRevoked, ...existingUuids])),
    );
    await cache.delete(AUTH_CACHE_KEY + userId);
    return true;
  },

  // Periodically update the last active timestamp of a session (throttled & guarded against concurrent revocation).
  async touchSession(
    userId: string,
    currentUuid: string,
    ip?: string,
    userAgent?: string,
  ): Promise<void> {
    const authInfo = await cache.get<AuthInfo>(AUTH_CACHE_KEY + userId);
    if (!authInfo || !authInfo.sessions) {
      return;
    }

    const session = authInfo.sessions.find((s) => s.uuid === currentUuid);
    const now = Date.now();

    // Only update if at least 60 seconds have passed since last touch
    if (session && now - session.lastActive > 60000) {
      const revokedUuids = await this.getRevokedUuids(userId);
      if (revokedUuids.includes(currentUuid)) {
        return;
      }

      const latestAuth = await cache.get<AuthInfo>(AUTH_CACHE_KEY + userId);
      if (
        !latestAuth ||
        !latestAuth.uuidList.includes(currentUuid) ||
        !latestAuth.sessions
      ) {
        return;
      }

      const latestSession = latestAuth.sessions.find(
        (s) => s.uuid === currentUuid,
      );
      if (!latestSession) {
        return;
      }

      const ipChanged = Boolean(
        ip &&
        ip !== "unknown" &&
        latestSession.ip !== "unknown" &&
        latestSession.ip !== ip,
      );
      const uaChanged = Boolean(
        userAgent &&
        latestSession.userAgent !== "unknown" &&
        latestSession.userAgent !== userAgent,
      );
      if (ipChanged || uaChanged) {
        latestSession.anomalyCount = (latestSession.anomalyCount || 0) + 1;
        const { logSecurityAudit } = await import("@/server/lib/audit");
        logSecurityAudit({
          action: "SESSION_ANOMALY",
          userId,
          clientIp: ip,
          targetId: currentUuid,
          details: {
            ipChanged,
            uaChanged,
            previousIp: latestSession.ip,
            previousUserAgent: latestSession.userAgent,
          },
        });
        void sendSessionAnomalyAlert(
          userId,
          latestAuth.username,
          ip,
          userAgent,
        );
        if (process.env.ANOMALY_REVOKE === "true") {
          await this.revokeSession(userId, currentUuid);
          return;
        }
      }
      latestSession.lastActive = now;
      if (ip && ip !== "unknown") {
        latestSession.ip = ip;
      }
      if (userAgent) {
        latestSession.userAgent = userAgent;
      }
      await cache.set(AUTH_CACHE_KEY + userId, latestAuth, {
        ttl: AUTH_CACHE_TTL,
      });
    }
  },

  /**
   * Resolve and validate session auth from cache or DB while preserving multi-device UUIDs on cold-cache recovery.
   */
  async resolveValidatedSession(
    userId: string | null,
    uuid: string | null,
    tokenVersion: number,
    options?: {
      skipDbFallback?: boolean;
      idleTimeoutMs?: number;
      loadUser?: (id: string) => Promise<{
        userId: string;
        username: string;
        avatar: string;
        type: number;
        status?: number;
        tokenVersion?: number;
      } | null>;
    },
  ): Promise<{ authInfo: AuthInfo | null; userDisabled: boolean }> {
    if (!userId || !uuid) {
      return { authInfo: null, userDisabled: false };
    }

    let authInfo = await cache.get<AuthInfo>(AUTH_CACHE_KEY + userId);

    // Always verify DB-persisted revocation list when DB is available so cached writes cannot resurrect a revoked session
    if (!options?.skipDbFallback) {
      const revokedUuids = await this.getRevokedUuids(userId);
      if (revokedUuids.includes(uuid)) {
        return { authInfo: null, userDisabled: false };
      }
    }

    const needsColdRehydrate = !authInfo;
    const needsMultiDeviceMerge = Boolean(
      authInfo &&
      authInfo.rehydrated &&
      authInfo.status !== UserStatusEnum.DISABLE &&
      (authInfo.tokenVersion ?? 1) === tokenVersion &&
      !authInfo.uuidList.includes(uuid),
    );

    if (
      (needsColdRehydrate || needsMultiDeviceMerge) &&
      !options?.skipDbFallback
    ) {
      const fetchUser =
        options?.loadUser ??
        (async (id: string) =>
          (await import("@/server/service/user-service")).userService.getById(
            id,
          ));
      const user = await fetchUser(userId);

      if (!user) {
        return { authInfo: null, userDisabled: false };
      }
      if (user.status === UserStatusEnum.DISABLE) {
        return { authInfo: null, userDisabled: true };
      }

      const dbTokenVersion = user.tokenVersion ?? 1;
      if (dbTokenVersion !== tokenVersion) {
        return { authInfo: null, userDisabled: false };
      }

      const revokedUuids = await this.getRevokedUuids(userId);
      if (revokedUuids.includes(uuid)) {
        return { authInfo: null, userDisabled: false };
      }

      const mergedUuids = Array.from(
        new Set([
          ...(authInfo?.tokenVersion === dbTokenVersion
            ? authInfo.uuidList
            : []),
          uuid,
        ]),
      ).slice(-10);

      const existingSessions =
        authInfo?.tokenVersion === dbTokenVersion &&
        Array.isArray(authInfo.sessions)
          ? authInfo.sessions
          : [];
      const nowTs = Date.now();
      const mergedSessions = existingSessions.some((s) => s.uuid === uuid)
        ? existingSessions
        : [
            ...existingSessions,
            {
              uuid,
              lastActive: nowTs,
              createdAt: nowTs,
              ip: "unknown",
              userAgent: "Restored session",
              deviceLabel: "Restored session",
              deviceType: "unknown" as const,
            },
          ].slice(-10);

      authInfo = {
        userId: user.userId,
        username: user.username,
        avatar: user.avatar,
        type: user.type,
        status: user.status,
        tokenVersion: dbTokenVersion,
        uuidList: mergedUuids,
        sessions: mergedSessions,
        rehydrated: true,
      };
      await cache
        .set(AUTH_CACHE_KEY + userId, authInfo, { ttl: AUTH_CACHE_TTL })
        .catch(() => {});
    }

    const cachedTokenVersion = authInfo?.tokenVersion ?? 1;
    if (
      !authInfo ||
      authInfo.status === UserStatusEnum.DISABLE ||
      cachedTokenVersion !== tokenVersion ||
      !authInfo.uuidList.includes(uuid)
    ) {
      return {
        authInfo: null,
        userDisabled: authInfo?.status === UserStatusEnum.DISABLE,
      };
    }

    const idleTimeoutMs =
      options?.idleTimeoutMs ??
      (Number(process.env.SESSION_IDLE_TIMEOUT_MS) || 24 * 60 * 60 * 1000);
    if (authInfo.sessions && authInfo.sessions.length > 0) {
      const activeSession = authInfo.sessions.find((s) => s.uuid === uuid);
      if (
        activeSession?.lastActive &&
        Date.now() - activeSession.lastActive > idleTimeoutMs
      ) {
        this.revokeSession(authInfo.userId, uuid).catch(() => {});
        return { authInfo: null, userDisabled: false };
      }
    }

    return { authInfo, userDisabled: false };
  },
};

export { sessionService };
