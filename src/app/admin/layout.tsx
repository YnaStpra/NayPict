import { requireAdminLayoutSession } from '@/lib/admin-auth';

// Force dynamic server-side authorization checks for all administrative routes
export const dynamic = 'force-dynamic';

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await requireAdminLayoutSession();
  return <>{children}</>;
}
