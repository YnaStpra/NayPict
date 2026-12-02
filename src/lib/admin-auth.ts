import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { getLoginInfo } from '@/lib/cookie';
import { UserStatusEnum, UserTypeEnum } from '@/server/enums/user-enum';
import { userService } from '@/server/service/user-service';
import { sessionService } from '@/server/service/session-service';

/**
 * Enforce full server-side authentication, session validity, and ADMIN role authorization
 * directly inside Server Component layouts (defense-in-depth independent of edge proxy).
 */
export async function requireAdminLayoutSession(): Promise<{ userId: string; uuid: string }> {
  const cookieStore = await cookies();
  const cookieHeader = cookieStore
    .getAll()
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');

  if (!cookieHeader) {
    redirect('/login');
  }

  const { userId, uuid, tokenVersion } = await getLoginInfo(cookieHeader);
  if (!userId || !uuid) {
    redirect('/login');
  }

  const user = await userService.getById(userId).catch(() => null);
  if (!user || user.status === UserStatusEnum.DISABLE) {
    redirect('/login');
  }

  if ((user.tokenVersion ?? 1) !== tokenVersion) {
    redirect('/login');
  }

  const revokedUuids = await sessionService.getRevokedUuids(userId).catch((): string[] => []);
  if (revokedUuids.includes(uuid)) {
    redirect('/login');
  }

  if (user.type !== UserTypeEnum.ADMIN) {
    notFound();
  }

  return { userId, uuid };
}
