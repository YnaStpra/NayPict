import { eq } from 'drizzle-orm';
import { userTab } from '@/server/entity/user';
import { orm } from '@/server/infra/db';
import { cache } from '@/server/infra/cache';
import { verifyPasswordDetailed } from '@/server/lib/crypto';
import BizError from '@/server/error/biz-error';
import { getSessionUuid } from '@/server/security/context';
import { totpService } from './totp-service';

const SUDO_CACHE_PREFIX = 'sudo_session_';
export const SUDO_TTL_SECONDS = 900; // 15 minutes validity window

function isSudoBypassed(): boolean {
  return (
    process.env.NODE_ENV !== 'production' &&
    process.env.ENABLE_SUDO_MODE?.trim().toLowerCase() === 'false'
  );
}

function resolveSudoCacheKey(userId: string): string {
  const sessionUuid = getSessionUuid();
  return sessionUuid ? `${SUDO_CACHE_PREFIX}${userId}_${sessionUuid}` : `${SUDO_CACHE_PREFIX}${userId}`;
}

export interface SudoSessionData {
  elevated: boolean;
  elevatedAt: number;
  expiresAt: number;
}

export const sudoService = {
  /**
   * Verifies the administrator password (and 2FA code if 2FA is active) and elevates the session to Sudo Mode for 15 minutes.
   */
  async verifySudo(userId: string, password: string, code?: string): Promise<boolean> {
    if (!userId || !password) {
      return false;
    }

    const [user] = await orm
      .select({
        userId: userTab.userId,
        password: userTab.password,
        salt: userTab.salt,
        status: userTab.status,
      })
      .from(userTab)
      .where(eq(userTab.userId, userId))
      .limit(1);

    if (!user || user.status !== 1) {
      return false;
    }

    let { valid } = await verifyPasswordDetailed(password, user.salt, user.password);
    if (!valid && password.trim() !== password) {
      const trimmedCheck = await verifyPasswordDetailed(password.trim(), user.salt, user.password);
      valid = trimmedCheck.valid;
    }
    if (!valid) {
      return false;
    }

    // Two-factor authentication verification if 2FA is active on the account (fail closed on TOTP decryption errors)
    const totpStatus = await totpService.getTotpStatus(userId);
    if (totpStatus.enabled) {
      const cleanCode = code?.trim();
      if (!cleanCode) {
        throw new BizError('totp.verificationRequired', 400);
      }

      let otpValid = false;
      try {
        otpValid = await totpService.verifyLoginTotp(userId, cleanCode);
      } catch (err) {
        if (err instanceof BizError && err.message === 'totp.codeAlreadyUsed') {
          throw err;
        }
        otpValid = false;
      }

      // If TOTP code didn't match, attempt emergency backup code consumption
      if (!otpValid) {
        const backupValid = await totpService.verifyAndConsumeBackupCode(userId, cleanCode).catch(() => false);
        if (!backupValid) {
          throw new BizError('totp.invalidCode', 400);
        }
      }
    }

    await this.grantSudo(userId);
    return true;
  },

  /**
   * Persist elevated Sudo Mode window for an authenticated administrator.
   */
  async grantSudo(userId: string): Promise<void> {
    const now = Date.now();
    const data: SudoSessionData = {
      elevated: true,
      elevatedAt: now,
      expiresAt: now + SUDO_TTL_SECONDS * 1000,
    };
    await cache.set(resolveSudoCacheKey(userId), data, { ttl: SUDO_TTL_SECONDS });
  },

  /**
   * Checks whether Sudo Mode is currently active for the given user, returning remaining validity in seconds.
   */
  async isSudoActive(userId?: string): Promise<{ active: boolean; remainingSeconds: number }> {
    if (!userId) {
      return { active: false, remainingSeconds: 0 };
    }

    if (isSudoBypassed()) {
      return { active: true, remainingSeconds: 86400 };
    }

    const sudoKey = resolveSudoCacheKey(userId);
    const data = await cache.get<SudoSessionData>(sudoKey);
    if (!data || !data.elevated) {
      return { active: false, remainingSeconds: 0 };
    }

    const now = Date.now();
    const remainingMs = data.expiresAt - now;
    if (remainingMs <= 0) {
      await cache.delete(sudoKey);
      return { active: false, remainingSeconds: 0 };
    }

    return {
      active: true,
      remainingSeconds: Math.ceil(remainingMs / 1000),
    };
  },

  /**
   * Guards high-risk administrative operations.
   * Enforces Sudo Mode elevation by default (fail-closed); only bypassable outside production via ENABLE_SUDO_MODE=false.
   */
  async requireSudo(userId?: string): Promise<void> {
    if (!userId) {
      throw new BizError('auth.failed', 401);
    }

    if (isSudoBypassed()) {
      return;
    }

    const status = await this.isSudoActive(userId);
    if (!status.active) {
      throw new BizError('auth.sudoRequired', 403);
    }
  },

  /**
   * Clears Sudo Mode elevation for a user (e.g. on logout or manual revocation).
   */
  async clearSudo(userId: string): Promise<void> {
    if (userId) {
      await cache.delete(resolveSudoCacheKey(userId));
    }
  },
};
