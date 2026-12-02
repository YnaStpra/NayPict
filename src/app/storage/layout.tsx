import { StorageProvider } from "@/app/storage/provider"
import { requireAdminLayoutSession } from "@/lib/admin-auth"
import { storageService } from "@/server/service/storage-service"

export const dynamic = 'force-dynamic'

interface StorageLayoutProps {
  children: React.ReactNode
}

// Server query storage configuration list, and provided to /storage Page initialization form.
export default async function StorageLayout({ children }: StorageLayoutProps) {
  await requireAdminLayoutSession()

  const data = await storageService.list()

  return (
    <StorageProvider initialStorageList={data.list}>
      {children}
    </StorageProvider>
  )
}
