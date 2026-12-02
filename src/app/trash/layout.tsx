import { TrashProvider } from "@/app/trash/provider"
import { requireAdminLayoutSession } from "@/lib/admin-auth"
import { PHOTO_LIST_PAGE_SIZE } from "@/server/const/global"
import { PhotoStatusEnum } from "@/server/enums/photo-enum"
import { photoService } from "@/server/service/photo-service"

export const dynamic = 'force-dynamic'

interface TrashLayoutProps {
  children: React.ReactNode
}

// Server side prefetch recycled photos for /trash page.
export default async function TrashLayout({ children }: TrashLayoutProps) {
  const { userId } = await requireAdminLayoutSession()

  const data = await photoService.list({
    size: PHOTO_LIST_PAGE_SIZE,
    cursorPhotoId: null,
    cursorTime: null,
    status: PhotoStatusEnum.DELETE,
    albumId: null,
  }, userId)

  return (
    <TrashProvider initialPhotos={data.list}>
      {children}
    </TrashProvider>
  )
}
