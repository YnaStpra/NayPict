import crypto from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { orm, readOrm } from "@/server/infra/db";
import { cache } from "@/server/infra/cache";
import { userTab } from "@/server/entity/user";
import { webauthnCredentialTab } from "@/server/entity/webauthn";
import { UserStatusEnum } from "@/server/enums/user-enum";
import BizError from "@/server/error/biz-error";
import { createId } from "@/server/lib/id";
import { createLoginToken } from "@/server/lib/jwt";
import { verifyTurnstileToken } from "@/server/lib/turnstile";
import {
  accountLockoutRateLimiter,
  loginRateLimiter,
} from "@/server/lib/rate-limiter";
import { logSecurityAudit } from "@/server/lib/audit";
import { sendSecurityAlertWebhook } from "@/server/lib/security-alert";
import { parseUserAgent } from "@/server/lib/user-agent";
import { loginService } from "@/server/service/login-service";
import { userService } from "@/server/service/user-service";
import { sudoService } from "@/server/service/sudo-service";
import type { ResolvedWebauthnRp } from "@/server/lib/webauthn-rp";

const CHALLENGE_TTL_SECONDS = 300;
const MAX_PASSKEYS_PER_USER = 15;

interface RegistrationChallengePayload {
  challenge: string;
  rpID: string;
  expectedOrigins: string[];
  userId: string;
}

interface AuthenticationChallengePayload {
  challenge: string;
  rpID: string;
  expectedOrigins: string[];
  ipSubnet: string;
  userId?: string;
}

function getIpSubnet(ip: string): string {
  if (!ip) return "unknown";
  if (ip.includes(".")) {
    return ip.split(".").slice(0, 3).join(".");
  }
  return ip.split(":").slice(0, 4).join(":");
}

function parseTransports(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === "string")
      : [];
  } catch {
    return [];
  }
}

export const webauthnService = {
  async hasCredentials(userId: string): Promise<boolean> {
    const [credential] = await orm
      .select({ id: webauthnCredentialTab.id })
      .from(webauthnCredentialTab)
      .where(eq(webauthnCredentialTab.userId, userId))
      .limit(1);
    return Boolean(credential);
  },

  async listCredentials(userId: string) {
    const rows = await readOrm
      .select({
        id: webauthnCredentialTab.id,
        name: webauthnCredentialTab.name,
        deviceType: webauthnCredentialTab.deviceType,
        backedUp: webauthnCredentialTab.backedUp,
        createdAt: webauthnCredentialTab.createdAt,
        lastUsedAt: webauthnCredentialTab.lastUsedAt,
      })
      .from(webauthnCredentialTab)
      .where(eq(webauthnCredentialTab.userId, userId))
      .orderBy(desc(webauthnCredentialTab.createdAt));

    return rows.map((row) => ({
      ...row,
      backedUp: row.backedUp === 1,
    }));
  },

  async deleteCredential(id: string, userId: string): Promise<void> {
    if (!id?.trim()) {
      throw new BizError("webauthn.credentialNotFound", 404);
    }

    const [existing] = await readOrm
      .select({
        id: webauthnCredentialTab.id,
        name: webauthnCredentialTab.name,
      })
      .from(webauthnCredentialTab)
      .where(
        and(
          eq(webauthnCredentialTab.id, id.trim()),
          eq(webauthnCredentialTab.userId, userId),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new BizError("webauthn.credentialNotFound", 404);
    }

    await orm
      .delete(webauthnCredentialTab)
      .where(
        and(
          eq(webauthnCredentialTab.id, existing.id),
          eq(webauthnCredentialTab.userId, userId),
        ),
      );
  },

  async createRegistrationOptions(userId: string, rp: ResolvedWebauthnRp) {
    const [user] = await readOrm
      .select({
        userId: userTab.userId,
        username: userTab.username,
        status: userTab.status,
      })
      .from(userTab)
      .where(eq(userTab.userId, userId))
      .limit(1);

    if (!user || user.status === UserStatusEnum.DISABLE) {
      throw new BizError("login.unauthorized", 401);
    }

    const existing = await readOrm
      .select({
        credentialId: webauthnCredentialTab.credentialId,
        transports: webauthnCredentialTab.transports,
      })
      .from(webauthnCredentialTab)
      .where(eq(webauthnCredentialTab.userId, userId));

    if (existing.length >= MAX_PASSKEYS_PER_USER) {
      throw new BizError("webauthn.tooManyCredentials", 400);
    }

    const options = await generateRegistrationOptions({
      rpName: rp.rpName,
      rpID: rp.rpID,
      userName: user.username,
      userDisplayName: user.username,
      userID: new Uint8Array(Buffer.from(user.userId, "utf-8")),
      attestationType: "none",
      excludeCredentials: existing.map((cred) => ({
        id: cred.credentialId,
        transports: parseTransports(cred.transports),
      })),
      authenticatorSelection: {
        residentKey: "preferred",
        userVerification: "required",
      },
    });

    const payload: RegistrationChallengePayload = {
      challenge: options.challenge,
      rpID: rp.rpID,
      expectedOrigins: rp.expectedOrigins,
      userId,
    };
    await cache.set(`webauthn_reg_challenge_${userId}`, payload, {
      ttl: CHALLENGE_TTL_SECONDS,
    });

    return options;
  },

  async verifyAndSaveRegistration(
    userId: string,
    response: RegistrationResponseJSON,
    name?: string,
  ) {
    const challengeKey = `webauthn_reg_challenge_${userId}`;
    const pending = await cache.get<RegistrationChallengePayload>(challengeKey);
    // One-time challenge consumption prevents replay attacks
    await cache.delete(challengeKey);

    if (!pending || pending.userId !== userId) {
      throw new BizError("webauthn.challengeExpired", 400);
    }

    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response,
        expectedChallenge: pending.challenge,
        expectedOrigin: pending.expectedOrigins,
        expectedRPID: pending.rpID,
        requireUserVerification: true,
      });
    } catch (err) {
      console.warn("[WEBAUTHN] Registration verification failed:", err);
      throw new BizError("webauthn.verificationFailed", 400);
    }

    if (!verification.verified || !verification.registrationInfo) {
      throw new BizError("webauthn.verificationFailed", 400);
    }

    const { credential, credentialDeviceType, credentialBackedUp } =
      verification.registrationInfo;
    const safeName =
      (name || "Passkey")
        .replace(/[\x00-\x1f\x7f]/g, "")
        .trim()
        .slice(0, 48) || "Passkey";
    const recordId = createId();

    await orm.insert(webauthnCredentialTab).values({
      id: recordId,
      userId,
      credentialId: credential.id,
      publicKey: Buffer.from(credential.publicKey).toString("base64url"),
      counter: credential.counter,
      transports: JSON.stringify(credential.transports || []),
      deviceType: credentialDeviceType,
      backedUp: credentialBackedUp ? 1 : 0,
      name: safeName,
    });

    return {
      id: recordId,
      name: safeName,
      deviceType: credentialDeviceType,
      backedUp: credentialBackedUp,
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
    };
  },

  async createAuthenticationOptions(
    rp: ResolvedWebauthnRp,
    clientIp: string,
    username?: string,
  ) {
    let userId: string | undefined;
    let allowCredentials: { id: string; transports?: string[] }[] | undefined;

    const cleanUsername = username?.trim();
    if (cleanUsername) {
      const [user] = await readOrm
        .select({ userId: userTab.userId, status: userTab.status })
        .from(userTab)
        .where(eq(userTab.username, cleanUsername))
        .limit(1);

      if (user && user.status !== UserStatusEnum.DISABLE) {
        userId = user.userId;
        const userCreds = await readOrm
          .select({
            credentialId: webauthnCredentialTab.credentialId,
            transports: webauthnCredentialTab.transports,
          })
          .from(webauthnCredentialTab)
          .where(eq(webauthnCredentialTab.userId, user.userId));

        if (userCreds.length > 0) {
          allowCredentials = userCreds.map((c) => ({
            id: c.credentialId,
            transports: parseTransports(c.transports),
          }));
        }
      }
    }

    const options = await generateAuthenticationOptions({
      rpID: rp.rpID,
      allowCredentials,
      userVerification: "required",
    });

    const challengeToken = crypto.randomBytes(32).toString("base64url");
    const payload: AuthenticationChallengePayload = {
      challenge: options.challenge,
      rpID: rp.rpID,
      expectedOrigins: rp.expectedOrigins,
      ipSubnet: getIpSubnet(clientIp),
      userId,
    };
    await cache.set(`webauthn_auth_challenge_${challengeToken}`, payload, {
      ttl: CHALLENGE_TTL_SECONDS,
    });

    return { challengeToken, options };
  },

  async verifyAuthentication(
    params: {
      challengeToken: string;
      response: AuthenticationResponseJSON;
      turnstileToken?: string;
    },
    clientIp: string,
    clientMeta?: { userAgent?: string; acceptLanguage?: string },
  ) {
    if (!params.challengeToken || !params.response?.id) {
      throw new BizError("webauthn.verificationFailed", 400);
    }

    // Verify Cloudflare Turnstile CAPTCHA if configured
    if (process.env.TURNSTILE_SECRET_KEY) {
      const isHuman = await verifyTurnstileToken(
        params.turnstileToken || "",
        clientIp,
      );
      if (!isHuman) {
        logSecurityAudit({
          action: "AUTH_LOGIN_FAILED",
          clientIp,
          details: { method: "passkey", reason: "turnstile_failed" },
        });
        throw new BizError("login.captchaFailed", 403);
      }
    }

    const rateLimit = await loginRateLimiter.check(clientIp);
    if (!rateLimit.allowed) {
      throw new BizError("login.tooManyAttempts", 429);
    }

    const challengeKey = `webauthn_auth_challenge_${params.challengeToken}`;
    const pending =
      await cache.get<AuthenticationChallengePayload>(challengeKey);
    // One-time challenge consumption immediately
    await cache.delete(challengeKey);

    if (!pending || pending.ipSubnet !== getIpSubnet(clientIp)) {
      await loginRateLimiter.consume(clientIp);
      throw new BizError("webauthn.challengeExpired", 400);
    }

    const [credRow] = await readOrm
      .select()
      .from(webauthnCredentialTab)
      .where(eq(webauthnCredentialTab.credentialId, params.response.id))
      .limit(1);

    if (!credRow || (pending.userId && credRow.userId !== pending.userId)) {
      await loginRateLimiter.consume(clientIp);
      logSecurityAudit({
        action: "AUTH_LOGIN_FAILED",
        clientIp,
        details: { method: "passkey", reason: "unknown_credential" },
      });
      throw new BizError("webauthn.verificationFailed", 401);
    }

    const [user] = await readOrm
      .select()
      .from(userTab)
      .where(eq(userTab.userId, credRow.userId))
      .limit(1);

    if (!user || user.status === UserStatusEnum.DISABLE) {
      await loginRateLimiter.consume(clientIp);
      logSecurityAudit({
        action: "AUTH_LOGIN_FAILED",
        userId: credRow.userId,
        clientIp,
        details: { method: "passkey", reason: "account_disabled" },
      });
      throw new BizError("login.invalidCredentials", 401);
    }

    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response: params.response,
        expectedChallenge: pending.challenge,
        expectedOrigin: pending.expectedOrigins,
        expectedRPID: pending.rpID,
        requireUserVerification: true,
        credential: {
          id: credRow.credentialId,
          publicKey: new Uint8Array(
            Buffer.from(credRow.publicKey, "base64url"),
          ),
          counter: credRow.counter,
          transports: parseTransports(credRow.transports),
        },
      });
    } catch (err) {
      await loginRateLimiter.consume(clientIp);
      logSecurityAudit({
        action: "AUTH_LOGIN_FAILED",
        userId: user.userId,
        clientIp,
        details: {
          username: user.username,
          method: "passkey",
          reason: "assertion_error",
        },
      });
      console.warn("[WEBAUTHN] Authentication assertion failed:", err);
      throw new BizError("webauthn.verificationFailed", 401);
    }

    if (!verification.verified) {
      await loginRateLimiter.consume(clientIp);
      throw new BizError("webauthn.verificationFailed", 401);
    }

    await orm
      .update(webauthnCredentialTab)
      .set({
        counter: verification.authenticationInfo.newCounter,
        backedUp: verification.authenticationInfo.credentialBackedUp
          ? 1
          : credRow.backedUp,
        lastUsedAt: new Date().toISOString(),
      })
      .where(eq(webauthnCredentialTab.id, credRow.id));

    await loginRateLimiter.reset(clientIp);
    await accountLockoutRateLimiter.reset(user.username.trim().toLowerCase());

    const userAgent = clientMeta?.userAgent || "unknown";
    const ipSubnet = getIpSubnet(clientIp);
    const deviceFingerprint = crypto
      .createHash("sha256")
      .update(`${ipSubnet}|${userAgent}|${clientMeta?.acceptLanguage || ""}`)
      .digest("hex")
      .slice(0, 16);

    const fingerprintKey = `known_devices_${user.userId}`;
    const knownDevices = (await cache.get<string[]>(fingerprintKey)) || [];
    const isNewDevice =
      knownDevices.length > 0 && !knownDevices.includes(deviceFingerprint);
    const updatedDevices = [
      ...knownDevices.filter((d) => d !== deviceFingerprint),
      deviceFingerprint,
    ].slice(-10);
    await cache.set(fingerprintKey, updatedDevices, { ttl: 60 * 60 * 24 * 90 });

    const uuid = await loginService.saveAuthInfo(user, {
      ip: clientIp,
      userAgent,
    });
    const token = await createLoginToken(user.userId, uuid, user.tokenVersion);
    const userVo = await userService.getById(user.userId);

    logSecurityAudit({
      action: "AUTH_LOGIN_SUCCESS",
      userId: user.userId,
      clientIp,
      targetId: credRow.id,
      details: {
        username: user.username,
        method: "passkey",
        passkeyName: credRow.name,
        isNewDevice,
      },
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
          method: "passkey",
        },
      });
      void sendSecurityAlertWebhook({
        action: "AUTH_NEW_DEVICE_LOGIN",
        username: user.username,
        userId: user.userId,
        clientIp,
        ipSubnet,
        userAgent,
        method: "passkey",
      }).catch(() => {});
    }

    return { token, user: userVo, isNewDevice };
  },

  async createSudoOptions(userId: string, rp: ResolvedWebauthnRp) {
    const userCreds = await readOrm
      .select({
        credentialId: webauthnCredentialTab.credentialId,
        transports: webauthnCredentialTab.transports,
      })
      .from(webauthnCredentialTab)
      .where(eq(webauthnCredentialTab.userId, userId));

    if (userCreds.length === 0) {
      throw new BizError("webauthn.credentialNotFound", 400);
    }

    const options = await generateAuthenticationOptions({
      rpID: rp.rpID,
      allowCredentials: userCreds.map((c) => ({
        id: c.credentialId,
        transports: parseTransports(c.transports),
      })),
      userVerification: "required",
    });

    await cache.set(
      `webauthn_sudo_challenge_${userId}`,
      {
        challenge: options.challenge,
        rpID: rp.rpID,
        expectedOrigins: rp.expectedOrigins,
        userId,
      },
      { ttl: CHALLENGE_TTL_SECONDS },
    );

    return options;
  },

  async verifySudoAssertion(
    userId: string,
    response: AuthenticationResponseJSON,
  ): Promise<void> {
    if (!response?.id) {
      throw new BizError("webauthn.verificationFailed", 400);
    }

    const challengeKey = `webauthn_sudo_challenge_${userId}`;
    const pending = await cache.get<{
      challenge: string;
      rpID: string;
      expectedOrigins: string[];
      userId: string;
    }>(challengeKey);
    // Single-use challenge consumption prevents assertion replay
    await cache.delete(challengeKey);

    if (!pending || pending.userId !== userId) {
      throw new BizError("webauthn.challengeExpired", 400);
    }

    // Strict ownership check prevents elevating Sudo using another user's passkey
    const [credRow] = await readOrm
      .select()
      .from(webauthnCredentialTab)
      .where(
        and(
          eq(webauthnCredentialTab.credentialId, response.id),
          eq(webauthnCredentialTab.userId, userId),
        ),
      )
      .limit(1);

    if (!credRow) {
      throw new BizError("webauthn.credentialNotFound", 403);
    }

    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response,
        expectedChallenge: pending.challenge,
        expectedOrigin: pending.expectedOrigins,
        expectedRPID: pending.rpID,
        requireUserVerification: true,
        credential: {
          id: credRow.credentialId,
          publicKey: new Uint8Array(
            Buffer.from(credRow.publicKey, "base64url"),
          ),
          counter: credRow.counter,
          transports: parseTransports(credRow.transports),
        },
      });
    } catch (err) {
      console.warn("[WEBAUTHN-SUDO] Assertion verification failed:", err);
      throw new BizError("webauthn.verificationFailed", 401);
    }

    if (!verification.verified) {
      throw new BizError("webauthn.verificationFailed", 401);
    }

    await orm
      .update(webauthnCredentialTab)
      .set({
        counter: verification.authenticationInfo.newCounter,
        lastUsedAt: new Date().toISOString(),
      })
      .where(eq(webauthnCredentialTab.id, credRow.id));

    await sudoService.grantSudo(userId);
  },
};
