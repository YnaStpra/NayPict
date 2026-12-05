"use client"

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { AppSidebar } from "@/components/layout/app-sidebar"
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
} from "@/components/ui/breadcrumb"
import { Separator } from "@/components/ui/separator"
import {
  SidebarProvider,
  SidebarInset,
  SidebarTrigger,
} from "@/components/ui/sidebar"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { useApp } from "@/app/provider"
import { useRequireAdmin } from "@/hooks/use-require-admin"
import { Image, FolderOpen, Database, Trash2, Settings, Upload, ShieldCheck, LoaderCircle, BarChart3, BrushCleaning, Star } from "lucide-react"
import { usePhotoStore } from "@/store/photo-store"
import { landingPriorityGet } from "@/request/setting"
import { LandingPriorityDialog } from "@/components/admin/landing-priority-dialog"
import { AdminSecurityCard } from "@/components/admin/admin-security-card"

export default function AdminPage() {
  const router = useRouter()
  const { sidebarOpen, setSidebarOpen, title } = useApp()
  const { userInfo, isAdmin, checkingAuth } = useRequireAdmin()
  const openUpload = usePhotoStore((state) => state.openUpload)
  const [priorityDialogOpen, setPriorityDialogOpen] = useState(false)
  const [priorityCount, setPriorityCount] = useState<number | null>(null)

  useEffect(() => {
    if (isAdmin) {
      landingPriorityGet()
        .then((res) => setPriorityCount(res?.photoIds?.length ?? 0))
        .catch(() => {})
    }
  }, [isAdmin])

  if (checkingAuth) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-background">
        <LoaderCircle className="size-8 animate-spin text-primary" />
      </div>
    )
  }

  if (!userInfo || !isAdmin) {
    return null
  }

  const adminActions = [
    {
      title: "Photos & Uploads",
      description: "Upload media, edit details in bulk, and set download permissions.",
      icon: <Image className="size-5 stroke-[1.5] text-muted-foreground" aria-hidden="true" />,
      actionLabel: "Open Photos",
      onClick: () => router.push("/photos"),
    },
    {
      title: "Albums",
      description: "Create albums, update details, and choose cover photos.",
      icon: <FolderOpen className="size-5 stroke-[1.5] text-muted-foreground" aria-hidden="true" />,
      actionLabel: "Open Albums",
      onClick: () => router.push("/albums"),
    },
    {
      title: "Storage Settings",
      description: "Configure storage providers for uploads and media delivery.",
      icon: <Database className="size-5 stroke-[1.5] text-muted-foreground" aria-hidden="true" />,
      actionLabel: "Manage Storage",
      onClick: () => router.push("/storage"),
    },
    {
      title: "Storage Cleaner",
      description: "Scan buckets for unused files, incomplete uploads, and broken records.",
      icon: <BrushCleaning className="size-5 stroke-[1.5] text-muted-foreground" aria-hidden="true" />,
      actionLabel: "Open Cleaner",
      onClick: () => router.push("/admin/cleaner"),
    },
    {
      title: "Insights & Analytics",
      description: "Review visitor traffic, popular media, and engagement trends.",
      icon: <BarChart3 className="size-5 stroke-[1.5] text-muted-foreground" aria-hidden="true" />,
      actionLabel: "View Insights",
      onClick: () => router.push("/admin/insights"),
    },
    {
      title: "Trash & Recovery",
      description: "Review removed items, restore files, or delete them permanently.",
      icon: <Trash2 className="size-5 stroke-[1.5] text-muted-foreground" aria-hidden="true" />,
      actionLabel: "Open Trash",
      onClick: () => router.push("/trash"),
    },
    {
      title: "Landing Priority Photos",
      description: "Select up to 50 photos to feature in the landing gallery.",
      icon: <Star className="size-5 stroke-[1.5] text-muted-foreground" aria-hidden="true" />,
      actionLabel: priorityCount !== null ? `Edit Priority (${priorityCount}/50)` : "Edit Priority",
      onClick: () => setPriorityDialogOpen(true),
    },
    {
      title: "System Settings",
      description: "Manage cleanup rules, deduplication, watermarks, 2FA, passkeys, and backups.",
      icon: <Settings className="size-5 stroke-[1.5] text-muted-foreground" aria-hidden="true" />,
      actionLabel: "Open Settings",
      onClick: () => router.push("/settings"),
    },
  ]

  return (
    <SidebarProvider open={sidebarOpen} onOpenChange={setSidebarOpen}>
      <AppSidebar />
      <SidebarInset>
        <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center justify-between gap-2 bg-background/95 px-4 border-b">
          <div className="flex items-center gap-2">
            <SidebarTrigger className="-ml-1" />
            <Separator orientation="vertical" className="h-4" />
            <Breadcrumb>
              <BreadcrumbList>
                <BreadcrumbItem>
                  <BreadcrumbPage className="font-semibold flex items-center gap-2">
                    <ShieldCheck className="size-4 text-primary" aria-hidden="true" />
                    <span>Admin Dashboard</span>
                  </BreadcrumbPage>
                </BreadcrumbItem>
              </BreadcrumbList>
            </Breadcrumb>
          </div>
        </header>

        <main id="main-content" tabIndex={-1} className="p-4 sm:p-6 md:p-8 pb-24 md:pb-8 space-y-6 max-w-6xl mx-auto focus:outline-none">
          {/* Header Section */}
          <div className="rounded-xl bg-card p-6 border border-border/80">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="inline-block size-1.5 rounded-full bg-emerald-600 dark:bg-emerald-400" aria-hidden="true" />
                  <span>Admin session active</span>
                </div>
                <h1 className="text-2xl md:text-3xl font-medium tracking-tight text-foreground">
                  {title} Admin
                </h1>
                <p className="text-muted-foreground text-sm max-w-2xl">
                  Manage gallery media, upload photos and videos, organize albums, and configure storage.
                </p>
              </div>

              <Button
                size="default"
                className="gap-2 shrink-0 min-h-11 sm:min-h-9 h-auto cursor-pointer"
                onClick={() => openUpload(null)}
              >
                <Upload className="size-4 stroke-[1.5]" aria-hidden="true" />
                <span>Upload Media</span>
              </Button>
            </div>
          </div>

          {/* Security Center & Active Device Sessions Widget */}
          <AdminSecurityCard />

          {/* Quick Action Cards Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {adminActions.map((action) => (
              <Card key={action.title} className="flex flex-col justify-between border-border/80 hover:border-foreground/20 transition-colors duration-150">
                <CardHeader className="pb-3">
                  <div className="flex items-center justify-between">
                    <div className="p-2 rounded-lg bg-muted/60 border border-border/60">
                      {action.icon}
                    </div>
                  </div>
                  <CardTitle className="text-base font-medium mt-3">{action.title}</CardTitle>
                  <CardDescription className="text-xs leading-relaxed">
                    {action.description}
                  </CardDescription>
                </CardHeader>
                <CardContent className="pt-0 flex items-center justify-between gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full min-h-10 sm:min-h-8 h-auto cursor-pointer"
                    onClick={action.onClick}
                  >
                    <span>{action.actionLabel}</span>
                  </Button>
                </CardContent>
              </Card>
            ))}
          </div>
        </main>
      </SidebarInset>

      <LandingPriorityDialog
        open={priorityDialogOpen}
        onOpenChange={setPriorityDialogOpen}
        onSaved={(ids) => setPriorityCount(ids.length)}
      />
    </SidebarProvider>
  )
}
