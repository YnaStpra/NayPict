import { requireAdminLayoutSession } from '@/lib/admin-auth';

export const dynamic = 'force-dynamic';

export default async function DuplicatesLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await requireAdminLayoutSession();
  return <>{children}</>;
}
