"use client"

import { AppSidebar } from "@/components/layout/app-sidebar"
import { AlertDialogDestructive } from "@/components/common/alert-destructive"
import { AlbumAddDialog } from "@/components/album/album-add-dialog"
import { AlbumRenameDialog } from "@/components/album/album-rename-dialog"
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
import dynamic from "next/dynamic"
import { useEffect, useState } from "react"
import { ArrowUpDown, FolderOpen } from "lucide-react"
import { PullToRefresh } from "@/components/ui/pull-to-refresh"
import { useAlbumContext } from "@/app/albums/provider"
import { useApp } from "@/app/provider"
import { Button } from "@/components/ui/button"
import { albumAdd, albumArchive, albumDelete, albumList, albumReorder, albumSetName } from "@/request/album"
import { type AlbumVo } from "@/server/entity/vo/album"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { emitCatalogSync } from "@/lib/catalog-sync"

import { UserTypeEnum } from "@/server/enums/user-enum"

const AlbumMasonry = dynamic(
  () => import("@/components/album/album-masonry").then((mod) => mod.AlbumMasonry),
  { ssr: false },
)

const AlbumCoverDialog = dynamic(
  () => import("@/components/album/album-cover-dialog").then((mod) => mod.AlbumCoverDialog),
  { ssr: false },
)

const AlbumReorderGrid = dynamic(
  () => import("@/components/album/album-reorder-grid").then((mod) => mod.AlbumReorderGrid),
  { ssr: false },
)

export default function Page() {
  const t = useTranslations("albums")
  const { initialAlbums } = useAlbumContext()
  const { userInfo, sidebarOpen, setSidebarOpen, refreshAlbums } = useApp()
  const isAdmin = userInfo?.type === UserTypeEnum.ADMIN
  const [albums, setAlbums] = useState<AlbumVo[]>(initialAlbums)
  const [albumListKey, setAlbumListKey] = useState(0)
  const [renameOpen, setRenameOpen] = useState(false)
  const [renamingAlbum, setRenamingAlbum] = useState<AlbumVo | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deletingAlbum, setDeletingAlbum] = useState<AlbumVo | null>(null)
  const [coverDialogOpen, setCoverDialogOpen] = useState(false)
  const [coverAlbum, setCoverAlbum] = useState<AlbumVo | null>(null)
  const [isReordering, setIsReordering] = useState(false)

  useEffect(() => {
    const previousScrollRestoration = window.history.scrollRestoration

    window.history.scrollRestoration = "manual"
    window.scrollTo(0, 0)

    return () => {
      window.history.scrollRestoration = previousScrollRestoration
    }
  }, [])

  async function getAlbumList() {
    const data = await albumList(undefined, true)

    setAlbums(data)
    setAlbumListKey((prev) => prev + 1)
  }

  async function refreshAlbumData() {
    await getAlbumList()
    await refreshAlbums()
  }

  // Silently update album list when an album is mutated across devices or tabs
  useEffect(() => {
    const handleAlbumSync = () => {
      albumList(undefined, true)
        .then((fresh) => {
          setAlbums(fresh)
          setAlbumListKey((prev) => prev + 1)
        })
        .catch(() => {})
    }

    window.addEventListener("naypict:album-changed", handleAlbumSync)
    return () => window.removeEventListener("naypict:album-changed", handleAlbumSync)
  }, [])

  function addAlbum(name: string) {
    albumAdd({ name })
      .then(() => {
        toast.success(`Album "${name}" created`)
        emitCatalogSync("album")
        void refreshAlbumData()
      })
      .catch((err: unknown) => {
        console.error("Failed to add album:", err)
        toast.error((err as Error)?.message || "Could not create album.")
      })
  }

  function renameAlbum(album: AlbumVo) {
    setRenamingAlbum(album)
    setRenameOpen(true)
  }

  async function handleSaveReorder(orderedAlbums: AlbumVo[]) {
    try {
      await albumReorder({
        albumIds: orderedAlbums.map((a) => a.albumId),
      })
      setAlbums(orderedAlbums)
      setAlbumListKey((prev) => prev + 1)
      setIsReordering(false)
      toast.success(t("orderSaved") || "Album order saved")
      emitCatalogSync("album")
      void refreshAlbums()
    } catch (err: unknown) {
      console.error("Failed to save album order:", err)
      toast.error((err as Error)?.message || t("orderSaveFailed") || "Could not save album order.")
    }
  }

  function openDeleteAlbum(album: AlbumVo) {
    if (album.photoTotal === 0) {
      deleteAlbum(album)
      return
    }

    setDeletingAlbum(album)
    setDeleteOpen(true)
  }

  function deleteAlbum(album: AlbumVo) {
    const previousAlbums = [...albums]
    // Optimistically remove album from local state
    setAlbums((prev) => prev.filter((a) => a.albumId !== album.albumId))

    albumDelete({
      albumId: album.albumId,
    })
      .then(() => {
        emitCatalogSync("all")
        void refreshAlbums()
      })
      .catch((err) => {
        console.error("Failed to delete album:", err)
        setAlbums(previousAlbums)
        toast.error("Could not delete album.")
      })
  }

  function archiveAlbum(album: AlbumVo) {
    const previousAlbums = albums
    setAlbums((prev) => prev.filter((a) => a.albumId !== album.albumId))
    albumArchive({ albumId: album.albumId })
      .then(() => {
        toast.success(`Archived "${album.name}"`)
        emitCatalogSync("all")
        refreshAlbums()
      })
      .catch((err: unknown) => {
        console.error("Failed to archive album:", err)
        setAlbums(previousAlbums)
        toast.error("Failed to archive album.")
      })
  }

  function confirmDeleteAlbum() {
    const album = deletingAlbum

    if (!album) {
      return
    }

    setDeleteOpen(false)
    setTimeout(() => {
      setDeletingAlbum(null)
    }, 300)

    deleteAlbum(album)
  }

  function renameAlbumName(name: string) {
    const album = renamingAlbum

    if (!album) {
      return
    }

    const previousAlbums = [...albums]
    // Optimistically update album name in local state
    setAlbums((prev) =>
      prev.map((a) => (a.albumId === album.albumId ? { ...a, name } : a))
    )

    setRenameOpen(false)
    setTimeout(() => {
      setRenamingAlbum(null)
    }, 300)

    albumSetName({
      albumId: album.albumId,
      name,
    })
      .then(() => {
        emitCatalogSync("album")
        void refreshAlbums()
      })
      .catch((err) => {
        console.error("Failed to rename album:", err)
        setAlbums(previousAlbums)
        toast.error("Failed to rename album.")
      })
  }

  function handleRenameOpenChange(open: boolean) {
    setRenameOpen(open)

    if (!open) {
      setRenamingAlbum(null)
    }
  }

  function handleDeleteOpenChange(open: boolean) {
    setDeleteOpen(open)

    if (!open) {
      setTimeout(() => {
        setDeletingAlbum(null)
      }, 300)
    }
  }

  function openChangeCover(album: AlbumVo) {
    setCoverAlbum(album)
    setCoverDialogOpen(true)
  }

  function handleCoverOpenChange(open: boolean) {
    setCoverDialogOpen(open)
    if (!open) {
      setTimeout(() => {
        setCoverAlbum(null)
      }, 300)
    }
  }

  return (
    <>
      <SidebarProvider open={sidebarOpen} onOpenChange={setSidebarOpen}>
        <AppSidebar />
        <SidebarInset>
          <header
            className="sticky top-0 z-30 flex h-12 shrink-0 items-center justify-between gap-2 bg-background/95 backdrop-blur-md border-b transition-[width,height] ease-linear">
            <div className="flex min-w-0 items-center gap-2 px-4">
              <SidebarTrigger className="-ml-1" />
              <Separator
                orientation="vertical"
                className="mr-2 data-vertical:h-4 data-vertical:self-auto"
              />
              <Breadcrumb>
                <BreadcrumbList>
                  <BreadcrumbItem>
                    <BreadcrumbPage>{t("title")}</BreadcrumbPage>
                  </BreadcrumbItem>
                </BreadcrumbList>
              </Breadcrumb>
            </div>
            <div className="flex items-center gap-2 px-4 z-30">
              {albums && albums.length > 0 && (
                <div
                  className="flex items-center gap-1.5 bg-muted/70 text-foreground text-xs font-semibold px-2.5 py-1 rounded-lg border border-border/50 select-none shadow-2xs tabular-nums"
                  title={`${albums.length} Albums`}
                >
                  <FolderOpen className="size-3.5 text-amber-700 dark:text-amber-400 shrink-0" />
                  <span>{albums.length}</span>
                </div>
              )}
              {isAdmin && !isReordering && (
                <>
                  {albums.length > 1 && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setIsReordering(true)}
                      className="gap-1.5 cursor-pointer text-xs min-h-10 md:min-h-8 h-auto rounded-lg border-border/60 hover:bg-muted transition-colors duration-150"
                    >
                      <ArrowUpDown className="size-3.5 stroke-[1.5] text-muted-foreground" />
                      <span>{t("reorder") || "Reorder"}</span>
                    </Button>
                  )}
                  <AlbumAddDialog title={t("addTitle")} onNameConfirm={addAlbum} />
                </>
              )}
            </div>
          </header>
          <PullToRefresh
            onRefresh={refreshAlbumData}
            disabled={isReordering || renameOpen || deleteOpen || coverDialogOpen}
          >
            <main id="main-content" tabIndex={-1} className="px-2 md:pl-3 md:pr-2 pb-24 md:pb-8 focus:outline-none">
              {isReordering ? (
                <AlbumReorderGrid
                  albums={albums}
                  onSave={handleSaveReorder}
                  onCancel={() => setIsReordering(false)}
                />
              ) : (
                <AlbumMasonry
                  albums={albums}
                  resetKey={albumListKey}
                  onAlbumRename={isAdmin ? renameAlbum : undefined}
                  onAlbumDelete={isAdmin ? openDeleteAlbum : undefined}
                  onAlbumChangeCover={isAdmin ? openChangeCover : undefined}
                  onAlbumArchive={isAdmin ? archiveAlbum : undefined}
                />
              )}
            </main>
          </PullToRefresh>
        </SidebarInset>
      </SidebarProvider>
      {renamingAlbum && (
        <AlbumRenameDialog
          open={renameOpen}
          name={renamingAlbum.name}
          onOpenChange={handleRenameOpenChange}
          onNameConfirm={renameAlbumName}
        />
      )}
      <AlbumCoverDialog
        open={coverDialogOpen}
        album={coverAlbum}
        onOpenChange={handleCoverOpenChange}
        onSuccess={refreshAlbumData}
      />
      <AlertDialogDestructive
        open={deleteOpen}
        onOpenChange={handleDeleteOpenChange}
        title={t("deleteTitle")}
        description={t("deleteDescription")}
        onConfirm={confirmDeleteAlbum}
      />
    </>
  )
}
