import { and, eq, sql } from "drizzle-orm";
import crypto from "node:crypto";
import { settingTab } from "@/server/entity/setting";
import { userTab } from "@/server/entity/user";
import { orm } from "@/server/infra/db";
import BizError from "@/server/error/biz-error";
import {
  generateOtpAuthUrl,
  generateTotpSecret,
  getQrCodeImageUrl,
  verifyTotpCode,
} from "@/server/lib/totp";
import { type TotpSetupVo, type TotpStatusVo } from "@/server/entity/vo/totp";
import { type TotpDisableBo } from "@/server/entity/bo/totp";
import { cache } from "@/server/infra/cache";
import { AUTH_CACHE_KEY } from "@/server/const/cache";
import {
  encryptData,
  decryptData,
  verifyPasswordDetailed,
} from "@/server/lib/crypto";

// This module manages TOTP configuration, verification, emergency backup codes, and related session revocation with AES-256-GCM encryption at rest.

interface TotpUserData {
  secret: string;
  enabled: boolean;
  createTime: string;
  backupCodes?: string[]; // SHA-256 hashes of single-use recovery codes
}

const BACKUP_CODE_HKDF_SALT = Buffer.from(
  "naypict:totp-backup-salt:v2",
  "utf8",
);
const BACKUP_CODE_HKDF_INFO = Buffer.from(
  "naypict:totp-backup-hmac:v2",
  "utf8",
);

function getBackupCodeHmacKeys(): Buffer[] {
  const masters = Array.from(
    new Set(
      [
        process.env.TOTP_ENCRYPTION_KEY?.trim(),
        process.env.TOTP_ENCRYPTION_KEY_PREVIOUS?.trim(),
        process.env.JWT_SECRET?.trim(),
        process.env.JWT_SECRET_PREVIOUS?.trim(),
      ].filter((value): value is string => Boolean(value)),
    ),
  );
  if (!masters.length) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        "FATAL: [SECURITY] TOTP_ENCRYPTION_KEY or JWT_SECRET must be configured in production.",
      );
    }
  }
  const effectiveMasters = masters.length
    ? masters
    : ["dev-totp-backup-fallback"];
  return effectiveMasters.map((master) =>
    Buffer.from(
      crypto.hkdfSync(
        "sha256",
        Buffer.from(master, "utf8"),
        BACKUP_CODE_HKDF_SALT,
        BACKUP_CODE_HKDF_INFO,
        32,
      ),
    ),
  );
}

function getBackupCodeHmacKey(): Buffer {
  return getBackupCodeHmacKeys()[0];
}

function hashBackupCodeKeyed(cleanCode: string): string {
  return crypto
    .createHmac("sha256", getBackupCodeHmacKey())
    .update(cleanCode)
    .digest("hex");
}

// Generate single-use emergency recovery codes (formatted xxxx-xxxx) with keyed HMAC-SHA256 digests
function generateEmergencyBackupCodes(count = 8): {
  plainCodes: string[];
  hashedCodes: string[];
} {
  const plainCodes: string[] = [];
  const hashedCodes: string[] = [];
  for (let i = 0; i < count; i++) {
    const raw = crypto.randomBytes(4).toString("hex").toLowerCase();
    const formatted = `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
    plainCodes.push(formatted);
    hashedCodes.push(hashBackupCodeKeyed(formatted));
  }
  return { plainCodes, hashedCodes };
}

// Retrieve master encryption key for 2FA secrets at rest.
function getEncryptionKey(): string {
  const key =
    process.env.TOTP_ENCRYPTION_KEY?.trim() || process.env.JWT_SECRET?.trim();
  if (!key) {
    throw new Error(
      "FATAL: [SECURITY] TOTP_ENCRYPTION_KEY or JWT_SECRET must be configured in environment to securely encrypt 2FA secrets.",
    );
  }
  return key;
}

function getEncryptionFallbackKeys(activeKey: string): string[] {
  return [
    process.env.TOTP_ENCRYPTION_KEY_PREVIOUS?.trim(),
    process.env.JWT_SECRET_PREVIOUS?.trim(),
    process.env.TOTP_ENCRYPTION_KEY
      ? process.env.JWT_SECRET?.trim()
      : undefined,
  ].filter((key): key is string => Boolean(key && key !== activeKey));
}

const totpService = {
  // Generate storage key for user TOTP config.
  getSettingKey(userId: string): string {
    return `totp_user_${userId}`;
  },

  // Get user's TOTP configuration status.
  async getTotpStatus(userId: string): Promise<TotpStatusVo> {
    const data = await this.getTotpData(userId);
    return {
      enabled: Boolean(data?.enabled),
      configured: Boolean(data?.secret),
    };
  },

  // Get user's TOTP configuration data, decrypting secret from AES-256-GCM storage (fail closed if enabled TOTP cannot decrypt).
  async getTotpData(userId: string): Promise<TotpUserData | null> {
    const key = this.getSettingKey(userId);
    const [row] = await orm
      .select()
      .from(settingTab)
      .where(eq(settingTab.key, key))
      .limit(1);

    if (!row || !row.value) {
      return null;
    }

    let data: TotpUserData;
    try {
      data = JSON.parse(row.value) as TotpUserData;
    } catch {
      throw new BizError("totp.decryptionFailed", 500);
    }

    if (data.secret) {
      try {
        const encryptionKey = getEncryptionKey();
        let usedPreviousKey = false;
        data.secret = await decryptData(data.secret, encryptionKey, {
          failClosed: true,
          scope: "totp",
          fallbackSecretKeys: getEncryptionFallbackKeys(encryptionKey),
          onFallbackKeyUsed: () => {
            usedPreviousKey = true;
          },
        });
        if (usedPreviousKey) {
          const updatedData = {
            ...data,
            secret: await encryptData(data.secret, encryptionKey, {
              scope: "totp",
            }),
          };
          await orm
            .update(settingTab)
            .set({ value: JSON.stringify(updatedData) })
            .where(
              and(eq(settingTab.key, key), eq(settingTab.value, row.value)),
            )
            .catch((err) => {
              console.warn(
                "[TOTP] Failed to re-encrypt secret with the active key:",
                err instanceof Error ? err.message : String(err),
              );
            });
        }
      } catch {
        if (data.enabled) {
          throw new BizError("totp.decryptionFailed", 500);
        }
        return null;
      }
    }
    return data;
  },

  // Initialize or setup Google Authenticator TOTP QR code for user with encrypted secret storage and emergency backup codes.
  async setupTotp(username: string, userId: string): Promise<TotpSetupVo> {
    const existingData = await this.getTotpData(userId);
    if (existingData?.enabled) {
      throw new BizError("totp.alreadyEnabled", 403);
    }

    let secret = existingData?.secret;
    const { plainCodes, hashedCodes } = generateEmergencyBackupCodes(8);
    let generatedBackupCodes: string[] | undefined = undefined;

    if (
      !secret ||
      !existingData?.backupCodes ||
      existingData.backupCodes.length === 0
    ) {
      secret = secret || generateTotpSecret();
      generatedBackupCodes = plainCodes;
      const key = this.getSettingKey(userId);
      const encryptedSecret = await encryptData(secret, getEncryptionKey(), {
        scope: "totp",
      });
      const data: TotpUserData = {
        secret: encryptedSecret,
        enabled: Boolean(existingData?.enabled),
        createTime: existingData?.createTime || new Date().toISOString(),
        backupCodes: hashedCodes,
      };

      await orm
        .insert(settingTab)
        .values({
          key,
          value: JSON.stringify(data),
        })
        .onConflictDoUpdate({
          target: settingTab.key,
          set: { value: JSON.stringify(data) },
        });
    }

    const otpauthUrl = generateOtpAuthUrl(secret, username, "NayPict");
    const qrCodeUrl = await getQrCodeImageUrl(otpauthUrl);

    return {
      secret,
      otpauthUrl,
      qrCodeUrl,
      enabled: Boolean(existingData?.enabled),
      backupCodes: generatedBackupCodes,
    };
  },

  // Verify initial setup 6-digit OTP code and enable 2FA for user.
  // Always uses the server-stored secret — ignores any client-supplied secret (MED-05)
  async verifyAndEnableTotp(
    code: string,
    _secretInput: string | undefined,
    userId: string,
  ): Promise<boolean> {
    const existingData = await this.getTotpData(userId);
    // Always read secret from DB — never trust the client-supplied value
    const secret = existingData?.secret;

    if (!secret) {
      throw new BizError("totp.notConfigured");
    }

    // Reject replayed codes within the verification window (HIGH-03)
    const replayKey = `totp_used_${userId}_${code}`;
    if (await cache.get(replayKey)) {
      throw new BizError("totp.codeAlreadyUsed");
    }

    const isValid = verifyTotpCode(secret, code);
    if (isValid) {
      // Mark this code as used for 90s (covers ±1 step window)
      await cache.set(replayKey, true, { ttl: 90 });
    }
    if (!isValid) {
      throw new BizError("totp.invalidCode");
    }

    const key = this.getSettingKey(userId);
    const encryptedSecret = await encryptData(secret, getEncryptionKey(), {
      scope: "totp",
    });
    const updatedData: TotpUserData = {
      secret: encryptedSecret,
      enabled: true,
      createTime: existingData?.createTime || new Date().toISOString(),
      backupCodes: existingData?.backupCodes,
    };

    // Persist the stronger 2FA policy and revoke pre-2FA sessions atomically.
    await orm.batch([
      orm
        .insert(settingTab)
        .values({
          key,
          value: JSON.stringify(updatedData),
        })
        .onConflictDoUpdate({
          target: settingTab.key,
          set: { value: JSON.stringify(updatedData) },
        }),
      orm
        .update(userTab)
        .set({ tokenVersion: sql`${userTab.tokenVersion} + 1` })
        .where(eq(userTab.userId, userId)),
    ]);
    await cache.delete(AUTH_CACHE_KEY + userId);

    return true;
  },

  // Disable 2FA Google Authenticator for user with mandatory password or OTP re-authentication.
  async disableTotp(userId: string, params?: TotpDisableBo): Promise<void> {
    const existingData = await this.getTotpData(userId);
    if (!existingData || !existingData.enabled) return;

    const [user] = await orm
      .select()
      .from(userTab)
      .where(eq(userTab.userId, userId))
      .limit(1);
    if (!user) {
      throw new BizError("user.notFound");
    }

    const password = params?.password?.trim();
    const code = params?.code?.trim();

    if (!password && !code) {
      throw new BizError("totp.verificationRequired");
    }

    let verified = false;

    // Verify account password if provided
    if (password) {
      const { valid } = await verifyPasswordDetailed(
        password,
        user.salt,
        user.password,
      );
      if (!valid) {
        throw new BizError("totp.invalidPassword");
      }
      verified = true;
    } else if (code) {
      // Otherwise verify 6-digit authenticator code
      const replayKey = `totp_used_${userId}_${code}`;
      if (await cache.get(replayKey)) {
        throw new BizError("totp.codeAlreadyUsed");
      }

      const isValid = verifyTotpCode(existingData.secret, code);
      if (!isValid) {
        throw new BizError("totp.invalidCode");
      }

      await cache.set(replayKey, true, { ttl: 90 });
      verified = true;
    }

    if (!verified) {
      throw new BizError("totp.verificationRequired");
    }

    const key = this.getSettingKey(userId);
    const encryptedSecret = await encryptData(
      existingData.secret,
      getEncryptionKey(),
      { scope: "totp" },
    );
    const updatedData: TotpUserData = {
      ...existingData,
      secret: encryptedSecret,
      enabled: false,
      backupCodes: undefined,
    };

    // Persist the weaker 2FA policy and revoke every previously authenticated session atomically.
    await orm.batch([
      orm
        .insert(settingTab)
        .values({
          key,
          value: JSON.stringify(updatedData),
        })
        .onConflictDoUpdate({
          target: settingTab.key,
          set: { value: JSON.stringify(updatedData) },
        }),
      orm
        .update(userTab)
        .set({ tokenVersion: sql`${userTab.tokenVersion} + 1` })
        .where(eq(userTab.userId, userId)),
    ]);
    await cache.delete(AUTH_CACHE_KEY + userId);
  },

  // Verify 6-digit TOTP code during login with replay protection (HIGH-03).
  async verifyLoginTotp(userId: string, code: string): Promise<boolean> {
    const data = await this.getTotpData(userId);

    if (!data || !data.secret) {
      throw new BizError("totp.notConfigured");
    }

    if (!data.enabled) {
      return true; // 2FA is not enabled for this user
    }

    // Reject replayed codes within the verification window
    const replayKey = `totp_used_${userId}_${code}`;
    if (await cache.get(replayKey)) {
      throw new BizError("totp.codeAlreadyUsed");
    }

    const isValid = verifyTotpCode(data.secret, code);
    if (!isValid) {
      throw new BizError("totp.invalidCode");
    }

    // Atomically mark this code as used for 90s to prevent concurrent replay
    const acquired = await cache.setNx(replayKey, true, { ttl: 90 });
    if (!acquired) {
      throw new BizError("totp.codeAlreadyUsed");
    }

    return true;
  },

  // Verify and consume a single-use emergency backup code (race-condition protected).
  async verifyAndConsumeBackupCode(
    userId: string,
    code: string,
  ): Promise<boolean> {
    const cleanCode = code.trim().toLowerCase();
    const keyedHashHex = hashBackupCodeKeyed(cleanCode);
    const keyedHashBuf = Buffer.from(keyedHashHex, "hex");
    const previousKeyHashBuffers = getBackupCodeHmacKeys()
      .slice(1)
      .map((keyValue) =>
        crypto.createHmac("sha256", keyValue).update(cleanCode).digest(),
      );
    const legacyHashBuf = crypto
      .createHash("sha256")
      .update(cleanCode)
      .digest();
    const key = this.getSettingKey(userId);

    for (let attempt = 0; attempt < 2; attempt++) {
      const [rawRow] = await orm
        .select()
        .from(settingTab)
        .where(eq(settingTab.key, key))
        .limit(1);
      if (!rawRow?.value) {
        return false;
      }

      const data = await this.getTotpData(userId);
      if (
        !data ||
        !data.enabled ||
        !data.backupCodes ||
        data.backupCodes.length === 0
      ) {
        return false;
      }

      // Constant-time search supporting both v2 keyed HMAC-SHA256 digests and legacy plain SHA-256 digests
      let matchedIndex = -1;
      for (let i = 0; i < data.backupCodes.length; i++) {
        const storedHashHex = data.backupCodes[i];
        if (typeof storedHashHex === "string" && storedHashHex.length === 64) {
          const storedHashBuf = Buffer.from(storedHashHex, "hex");
          if (
            (storedHashBuf.length === keyedHashBuf.length &&
              crypto.timingSafeEqual(storedHashBuf, keyedHashBuf)) ||
            previousKeyHashBuffers.some(
              (candidate) =>
                storedHashBuf.length === candidate.length &&
                crypto.timingSafeEqual(storedHashBuf, candidate),
            ) ||
            (storedHashBuf.length === legacyHashBuf.length &&
              crypto.timingSafeEqual(storedHashBuf, legacyHashBuf))
          ) {
            matchedIndex = i;
          }
        }
      }

      if (matchedIndex === -1) {
        return false;
      }

      // Atomically lock this recovery code to block concurrent double-consumption
      const consumeGuardKey = `totp_backup_consumed_${userId}_${keyedHashHex}`;
      const acquired = await cache.setNx(consumeGuardKey, true, { ttl: 300 });
      if (!acquired) {
        return false;
      }

      const remainingCodes = [...data.backupCodes];
      remainingCodes.splice(matchedIndex, 1);

      const encryptedSecret = await encryptData(
        data.secret,
        getEncryptionKey(),
        { scope: "totp" },
      );
      const updatedData: TotpUserData = {
        ...data,
        secret: encryptedSecret,
        backupCodes: remainingCodes,
      };

      const updated = await orm
        .update(settingTab)
        .set({ value: JSON.stringify(updatedData) })
        .where(and(eq(settingTab.key, key), eq(settingTab.value, rawRow.value)))
        .returning({ key: settingTab.key });

      if (updated.length > 0) {
        return true;
      }
    }

    return false;
  },
};

export { totpService };
