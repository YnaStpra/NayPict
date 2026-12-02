import { eq } from 'drizzle-orm';
import { readOrm } from '@/server/infra/db';
import { cache } from '@/server/infra/cache';
import { AUTH_CACHE_KEY } from '@/server/const/cache';
import { userTab } from '@/server/entity/user';
import { UserStatusEnum, UserTypeEnum } from '@/server/enums/user-enum';
import type { AuthInfo } from '@/server/entity/vo/auth';

/**
 * Determine whether the given userId belongs to an active administrator account.
 * Reads auth cache first and falls back to DB; fails closed on lookup errors.
 */
export async function resolveIsAdminUser(userId?: string | null): Promise<boolean> {
  const cleanUserId = userId?.trim();
  if (!cleanUserId) {
    return false;
  }

  try {
    const cachedAuth = await cache.get<AuthInfo>(AUTH_CACHE_KEY + cleanUserId);
    if (cachedAuth) {
      return cachedAuth.status !== UserStatusEnum.DISABLE && cachedAuth.type === UserTypeEnum.ADMIN;
    }

    const [user] = await readOrm
      .select({ type: userTab.type, status: userTab.status })
      .from(userTab)
      .where(eq(userTab.userId, cleanUserId))
      .limit(1);

    return Boolean(user && user.status !== UserStatusEnum.DISABLE && user.type === UserTypeEnum.ADMIN);
  } catch {
    return false;
  }
}
