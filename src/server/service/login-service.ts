import crypto from "node:crypto";
import { orm } from "@/server/infra/db";
import { userTab, type User } from "@/server/entity/user";
import { eq } from "drizzle-orm";
import BizError from "@/server/error/biz-error";
import { hashPassword, verifyPasswordDetailed } from "@/server/lib/crypto";
import { createId } from "@/server/lib/id";
import { createLoginToken } from "@/server/lib/jwt";
import { type LoginBo } from "@/server/entity/bo/login";
import { type AuthInfo, type SessionMeta } from "@/server/entity/vo/auth";
import { UserStatusEnum, UserTypeEnum } from "@/server/enums/user-enum";
import { cache } from "@/server/infra/cache";
import { AUTH_CACHE_TTL } from "@/server/const/global";
import { AUTH_CACHE_KEY } from "@/server/const/cache";
import { parseUserAgent } from "@/server/lib/user-agent";

import { type LoginVo } from "@/server/entity/vo/login";
import { totpService } from "@/server/service/totp-service";
import { userService } from "@/server/service/user-service";
import { sessionService } from "@/server/service/session-service";
import { sudoService } from "@/server/service/sudo-service";
import {
  accountLockoutRateLimiter,
  loginRateLimiter,
  totpRateLimiter,
} from "@/server/lib/rate-limiter";
import { verifyTurnstileToken } from "@/server/lib/turnstile";
import { logSecurityAudit } from "@/server/lib/audit";
import { sendSecurityAlertWebhook } from "@/server/lib/security-alert";
import {
  isAdminMfaEnforcementEnabled,
  mustUsePasskeyForAdminPasswordLogin,
} from "@/server/security/admin-mfa-policy";
import { webauthnService } from "@/server/service/webauthn-service";

// This module handles login authentication related services.

interface Temp2FaSession {
  userId: string;
  tokenVersion: number;
  ipSubnet?: string;
}

const loginService = {
  // Write user information to login cache, and return to this session uuid.
  async saveAuthInfo(
    user: Pick<
      User,
      "userId" | "username" | "avatar" | "type" | "status" | "tokenVersion"
    >,
    clientMeta?: { ip?: string; userAgent?: string },
  ): Promise<string> {
    const uuid = createId();
    const oldAuthInfo = await cache.get<AuthInfo>(AUTH_CACHE_KEY + user.userId);

    // Never carry session UUIDs across different credential versions; legacy cache entries imply version one.
    const oldTokenVersion = oldAuthInfo?.tokenVersion ?? 1;
    const oldUuids =
      oldAuthInfo && oldTokenVersion === user.tokenVersion
        ? oldAuthInfo.uuidList
        : [];
    const updatedUuids = [...oldUuids.filter((id) => id !== uuid), uuid].slice(
      -10,
    );

    const now = Date.now();
    const sanitizedUa =
      (clientMeta?.userAgent || "Browser")
        .replace(/[\x00-\x1f\x7f]/g, "")
        .slice(0, 255) || "Browser";
    const parsedUa = parseUserAgent(sanitizedUa);
    const newSession: SessionMeta = {
      uuid,
      ip: (clientMeta?.ip || "unknown").slice(0, 45),
      userAgent: sanitizedUa,
      deviceLabel: parsedUa.label,
      deviceType: parsedUa.deviceType,
      createdAt: now,
      lastActive: now,
    };

    const oldSessions =
      oldAuthInfo && oldTokenVersion === user.tokenVersion
        ? oldAuthInfo.sessions || []
        : [];
    const updatedSessions = [
      ...oldSessions.filter((s) => s.uuid !== uuid),
      newSession,
    ].slice(-10);

    const authInfo: AuthInfo = {
      userId: user.userId,
      username: user.username,
      avatar: user.avatar,
      type: user.type,
      status: user.status,
      tokenVersion: user.tokenVersion,
      uuidList: updatedUuids,
      sessions: updatedSessions,
    };

    await cache.set(AUTH_CACHE_KEY + user.userId, authInfo, {
      ttl: AUTH_CACHE_TTL,
    });
    return uuid;
  },

  // Verify username and password, with optional 2FA code verification and device anomaly detection.
  async login(
    params: LoginBo,
    clientIp: string,
    clientMeta?: { userAgent?: string; acceptLanguage?: string },
  ): Promise<LoginVo> {
    // Distributed rate limiting: max 5 failed attempts per 15 minutes per IP
    const rateLimit = await loginRateLimiter.check(clientIp);
    if (!rateLimit.allowed) {
      throw new BizError("login.tooManyAttempts");
    }

    // Cloudflare Turnstile Bot Verification on primary credential logins (tempToken step relies on verified step-1 session)
    if (!params.tempToken) {
      const isHuman = await verifyTurnstileToken(
        params.turnstileToken || "",
        clientIp,
      );
      if (!isHuman) {
        throw new BizError("login.captchaFailed");
      }
    }

    // IP & Device Fingerprint Anomaly Detection (ANOMALY-01)
    const userAgent = clientMeta?.userAgent || "unknown";
    const acceptLanguage = clientMeta?.acceptLanguage || "";
    const ipSubnet = clientIp.includes(".")
      ? clientIp.split(".").slice(0, 3).join(".")
      : clientIp.includes(":")
        ? clientIp.split(":").slice(0, 4).join(":")
        : clientIp;

    const deviceFingerprint = crypto
      .createHash("sha256")
      .update(`${userAgent}|${acceptLanguage}|${ipSubnet}`)
      .digest("hex")
      .slice(0, 32);

    if (params.tempToken) {
      const tempSession = await cache.get<Temp2FaSession>(
        `temp_2fa_${params.tempToken}`,
      );
      if (
        !tempSession ||
        typeof tempSession.userId !== "string" ||
        !Number.isInteger(tempSession.tokenVersion)
      ) {
        throw new BizError("totp.sessionExpired");
      }

      // Security: Cryptographic Subnet Binding (Prevent cross-network hijacking of temp 2FA tokens)
      if (tempSession.ipSubnet && tempSession.ipSubnet !== ipSubnet) {
        await cache.delete(`temp_2fa_${params.tempToken}`);
        await cache.delete(`temp_2fa_attempts_${params.tempToken}`);
        logSecurityAudit({
          action: "AUTH_2FA_SUBNET_MISMATCH",
          clientIp,
          details: {
            originalSubnet: tempSession.ipSubnet,
            currentSubnet: ipSubnet,
          },
        });
        throw new BizError("totp.sessionExpired");
      }

      if (!params.code) {
        throw new BizError("totp.codeRequired");
      }

      const [user] = await orm
        .select()
        .from(userTab)
        .where(eq(userTab.userId, tempSession.userId))
        .limit(1);
      if (
        !user ||
        user.status === UserStatusEnum.DISABLE ||
        user.tokenVersion !== tempSession.tokenVersion
      ) {
        await cache.delete(`temp_2fa_${params.tempToken}`);
        await cache.delete(`temp_2fa_attempts_${params.tempToken}`);
        throw new BizError("totp.sessionExpired");
      }

      // Distributed per-IP + user 2FA rate limit to block concurrent brute-force attempts
      const totpLimit = await totpRateLimiter.consume(
        `${clientIp}:${tempSession.userId}`,
      );
      if (!totpLimit.allowed) {
        await cache.delete(`temp_2fa_${params.tempToken}`);
        await cache.delete(`temp_2fa_attempts_${params.tempToken}`);
        throw new BizError("totp.sessionExpired");
      }

      // Check 2FA attempt counter for this tempToken (HIGH-06)
      const attemptKey = `temp_2fa_attempts_${params.tempToken}`;
      const totpAttempts = (await cache.get<number>(attemptKey)) ?? 0;
      if (totpAttempts >= 3) {
        // Lockout: invalidate tempToken after 3 failed guesses
        await cache.delete(`temp_2fa_${params.tempToken}`);
        await cache.delete(attemptKey);
        await loginRateLimiter.consume(clientIp);
        throw new BizError("totp.sessionExpired");
      }

      try {
        await totpService.verifyLoginTotp(tempSession.userId, params.code);
      } catch {
        const isBackupValid = await totpService.verifyAndConsumeBackupCode(
          tempSession.userId,
          params.code,
        );
        if (!isBackupValid) {
          // Increment failure counter
          await cache.set(attemptKey, totpAttempts + 1, { ttl: 300 });
          await loginRateLimiter.consume(clientIp);
          throw new BizError("totp.invalidCode");
        }
      }

      // Success: clean up both tempToken and attempt counter
      await cache.delete(`temp_2fa_${params.tempToken}`);
      await cache.delete(attemptKey);
      await loginRateLimiter.reset(clientIp);
      await accountLockoutRateLimiter.reset(user.username.trim().toLowerCase());

      // Record verified device fingerprint upon successful 2FA
      const fingerprintKey = `known_devices_${user.userId}`;
      const knownDevices = (await cache.get<string[]>(fingerprintKey)) || [];
      const isNewDevice =
        knownDevices.length > 0 && !knownDevices.includes(deviceFingerprint);

      const updatedDevices = [
        ...knownDevices.filter((d) => d !== deviceFingerprint),
        deviceFingerprint,
      ].slice(-10);
      await cache.set(fingerprintKey, updatedDevices, {
        ttl: 60 * 60 * 24 * 90,
      }); // 90 days TTL

      const uuid = await this.saveAuthInfo(user, {
        ip: clientIp,
        userAgent: clientMeta?.userAgent,
      });
      const token = await createLoginToken(
        user.userId,
        uuid,
        user.tokenVersion,
      );
      const userVo = await userService.getById(user.userId);

      logSecurityAudit({
        action: "AUTH_LOGIN_SUCCESS",
        userId: user.userId,
        clientIp,
        details: { username: user.username, method: "2fa_totp", isNewDevice },
      });

      if (isNewDevice) {
        logSecurityAudit({
          action: "AUTH_NEW_DEVICE_LOGIN",
          userId: user.userId,
          clientIp,
          details: {
            username: user.username,
            ipSubnet,
            deviceLabel: parseUserAgent(userAgent).label,
            method: "totp",
          },
        });
        void sendSecurityAlertWebhook({
          action: "AUTH_NEW_DEVICE_LOGIN",
          username: user.username,
          userId: user.userId,
          clientIp,
          ipSubnet,
          userAgent,
          method: "totp",
        }).catch(() => {});
      }

      return { token, user: userVo, isNewDevice };
    }

    const username = params.username?.trim();
    const normalizedUsername = username?.toLowerCase();

    if (!username || !params.password?.trim()) {
      throw new BizError("login.credentialsRequired");
    }

    // Account-Level Lockout (Anti-Distributed Password Spraying): max 10 failed attempts per 15 minutes per username
    const accountLimit =
      await accountLockoutRateLimiter.check(normalizedUsername);
    if (!accountLimit.allowed) {
      logSecurityAudit({
        action: "AUTH_ACCOUNT_LOCKED",
        clientIp,
        details: { username },
      });
      throw new BizError("login.accountLocked");
    }

    const [user] = await orm
      .select()
      .from(userTab)
      .where(eq(userTab.username, username))
      .limit(1);

    if (!user) {
      // Mitigate SEC-PHASE2-01: perform constant-time dummy Argon2id verification to equalize response latency
      const DUMMY_SALT = "AAAAAAAAAAAAAAAAAAAAAA==";
      const DUMMY_HASH =
        "$argon2id$v=19$m=65536,t=3,p=1$AAAAAAAAAAAAAAAAAAAAAA$8gdcMbloWkACX4/7Flf2YfQsm/ylRDEsmesuThzx8GA";
      await verifyPasswordDetailed(
        params.password || "dummy",
        DUMMY_SALT,
        DUMMY_HASH,
      ).catch(() => {});
      await loginRateLimiter.consume(clientIp);
      await accountLockoutRateLimiter.consume(normalizedUsername);
      logSecurityAudit({
        action: "AUTH_LOGIN_FAILED",
        clientIp,
        details: { username, reason: "user_not_found" },
      });
      throw new BizError("login.invalidCredentials");
    }

    if (user.status === UserStatusEnum.DISABLE) {
      await loginRateLimiter.consume(clientIp);
      await accountLockoutRateLimiter.consume(normalizedUsername);
      logSecurityAudit({
        action: "AUTH_LOGIN_FAILED",
        userId: user.userId,
        clientIp,
        details: { username, reason: "account_disabled" },
      });
      throw new BizError("login.invalidCredentials");
    }

    const { valid: isValidPassword, needsRehash } =
      await verifyPasswordDetailed(params.password, user.salt, user.password);

    if (!isValidPassword) {
      await loginRateLimiter.consume(clientIp);
      await accountLockoutRateLimiter.consume(normalizedUsername);
      logSecurityAudit({
        action: "AUTH_LOGIN_FAILED",
        userId: user.userId,
        clientIp,
        details: { username, reason: "invalid_password" },
      });
      throw new BizError("login.invalidCredentials");
    }

    // Transparent gradual migration: upgrade legacy SHA-256 to Argon2id upon successful authentication
    if (needsRehash) {
      try {
        const newHash = await hashPassword(params.password);
        await orm
          .update(userTab)
          .set({
            password: newHash.hash,
            salt: newHash.salt,
          })
          .where(eq(userTab.userId, user.userId));
        logSecurityAudit({
          action: "PASSWORD_HASH_UPGRADED",
          userId: user.userId,
          clientIp,
          details: { algorithm: "argon2id" },
        });
        console.log(
          `[SECURITY] Transparently upgraded password hash to Argon2id for user: ${user.username}`,
        );
      } catch (err) {
        console.warn(
          "[SECURITY] Failed to auto-upgrade password to Argon2id:",
          err,
        );
      }
    }

    // Check device fingerprint anomaly
    const fingerprintKey = `known_devices_${user.userId}`;
    const knownDevices = (await cache.get<string[]>(fingerprintKey)) || [];
    const isNewDevice =
      knownDevices.length > 0 && !knownDevices.includes(deviceFingerprint);

    if (isNewDevice) {
      console.warn(
        `[SECURITY ANOMALY DETECTED] Login from unrecognized device/network for user "${user.username}" (IP: ${clientIp}, Subnet: ${ipSubnet}, UA: ${userAgent.slice(0, 100)})`,
      );
    }

    // Check if Google Authenticator 2FA is enabled for this Admin/User
    const totpStatus = await totpService.getTotpStatus(user.userId);
    if (
      !totpStatus.enabled &&
      user.type === UserTypeEnum.ADMIN &&
      isAdminMfaEnforcementEnabled()
    ) {
      const hasPasskey = await webauthnService.hasCredentials(user.userId);
      if (
        mustUsePasskeyForAdminPasswordLogin(
          user.type,
          totpStatus.enabled,
          hasPasskey,
        )
      ) {
        logSecurityAudit({
          action: "AUTH_PASSWORD_LOGIN_BLOCKED_MFA",
          userId: user.userId,
          clientIp,
          details: { requiredMethod: "passkey" },
        });
        throw new BizError("login.passkeyRequired", 401);
      }
    }
    if (totpStatus.enabled) {
      if (params.code) {
        const directTotpLimit = await totpRateLimiter.consume(
          `${clientIp}:${user.userId}`,
        );
        if (!directTotpLimit.allowed) {
          throw new BizError("login.tooManyAttempts");
        }
        try {
          await totpService.verifyLoginTotp(user.userId, params.code);
        } catch {
          const isBackupValid = await totpService.verifyAndConsumeBackupCode(
            user.userId,
            params.code,
          );
          if (!isBackupValid) {
            await loginRateLimiter.consume(clientIp);
            await accountLockoutRateLimiter.consume(normalizedUsername);
            throw new BizError("totp.invalidCode");
          }
        }
        await totpRateLimiter.reset(`${clientIp}:${user.userId}`);
      } else {
        const tempToken = crypto.randomBytes(32).toString("base64url");
        const tempSession: Temp2FaSession = {
          userId: user.userId,
          tokenVersion: user.tokenVersion,
          ipSubnet,
        };
        await cache.set(`temp_2fa_${tempToken}`, tempSession, { ttl: 300 }); // 5 mins TTL
        return {
          token: null,
          require2Fa: true,
          tempToken,
          isNewDevice,
        };
      }
    }

    // Reset rate limiters on successful authentication
    await loginRateLimiter.reset(clientIp);
    await accountLockoutRateLimiter.reset(normalizedUsername);

    // Save trusted device fingerprint
    const updatedDevices = [
      ...knownDevices.filter((d) => d !== deviceFingerprint),
      deviceFingerprint,
    ].slice(-10);
    await cache.set(fingerprintKey, updatedDevices, { ttl: 60 * 60 * 24 * 90 });

    const uuid = await this.saveAuthInfo(user, {
      ip: clientIp,
      userAgent: clientMeta?.userAgent,
    });
    const token = await createLoginToken(user.userId, uuid, user.tokenVersion);
    const userVo = await userService.getById(user.userId);

    logSecurityAudit({
      action: "AUTH_LOGIN_SUCCESS",
      userId: user.userId,
      clientIp,
      details: { username: user.username, method: "password", isNewDevice },
    });

    if (isNewDevice) {
      logSecurityAudit({
        action: "AUTH_NEW_DEVICE_LOGIN",
        userId: user.userId,
        clientIp,
        details: {
          username: user.username,
          ipSubnet,
          deviceLabel: parseUserAgent(userAgent).label,
          method: "password",
        },
      });
      void sendSecurityAlertWebhook({
        action: "AUTH_NEW_DEVICE_LOGIN",
        username: user.username,
        userId: user.userId,
        clientIp,
        ipSubnet,
        userAgent,
        method: "password",
      }).catch(() => {});
    }

    return { token, user: userVo, isNewDevice };
  },

  // Remove current session from cache and database when logging out uuid to prevent resurrection.
  async logout(userId: string | null, uuid: string | null): Promise<void> {
    if (!userId || !uuid) {
      return;
    }

    await sessionService.revokeSession(userId, uuid);
    await sudoService.clearSudo(userId).catch(() => {});
  },
};

export { loginService };
