import { requireAdminLayoutSession } from '@/lib/admin-auth';

export const dynamic = 'force-dynamic';

export default async function CommentsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await requireAdminLayoutSession();
  return <>{children}</>;
}
