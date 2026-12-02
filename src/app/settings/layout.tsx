import { SettingProvider } from "@/app/settings/provider"
import { requireAdminLayoutSession } from "@/lib/admin-auth"
import { settingService } from "@/server/service/setting-service"

export const dynamic = 'force-dynamic'

interface SettingLayoutProps {
  children: React.ReactNode
}

// Server query system settings, and provided to /setting Page initialization display.
export default async function SettingLayout({ children }: SettingLayoutProps) {
  await requireAdminLayoutSession()

  const initialSetting = await settingService.get()

  return (
    <SettingProvider initialSetting={initialSetting}>
      {children}
    </SettingProvider>
  )
}
