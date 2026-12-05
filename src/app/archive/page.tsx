'use client';

import dynamic from "next/dynamic"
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
import { usePhotoList } from "@/hooks/use-photo-list"
import { PHOTO_LIST_PAGE_SIZE } from "@/server/const/global"
import { PhotoVisibilityEnum } from "@/server/enums/photo-enum"

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { toast } from "sonner"
import { PhotoMasonry } from "@/components/photo/photo-masonry"
import { photoList, photoRecycle } from "@/request/photo"
import { removePhotoIdFromUrl } from "@/lib/url"
import { albumAddPhoto, albumDelete, albumList, albumRemovePhoto, albumUnarchive } from "@/request/album"
import { emitCatalogSync } from "@/lib/catalog-sync"
import { useArchiveContext } from "@/app/archive/provider"
import { useApp } from "@/app/provider"
import { useRequireAdmin } from "@/hooks/use-require-admin"
import { PhotoMasonrySkeleton } from "@/components/photo/photo-masonry-skeleton"
import { GalleryBottomStatus } from "@/components/photo/gallery-bottom-status"
import { AlbumCard } from "@/components/album/album-card"
import { type AlbumVo } from "@/server/entity/vo/album"
import { Archive, FolderArchive, ImageIcon, Loader2, ShieldAlert } from "lucide-react"
import { useTranslations } from "next-intl"

const AlbumSelectDialog = dynamic(
  () => import("@/components/album/album-select-dialog").then((mod) => mod.AlbumSelectDialog),
  { ssr: false }
)

const PhotoViewer = dynamic(
  () => import("@/components/photo/photo-viewer").then((mod) => mod.PhotoViewer),
  { ssr: false }
)

const emptySubscribe = () => () => {}

export default function ArchivePage() {
  const isBrowser = useSyncExternalStore(emptySubscribe, () => true, () => false)
  const t = useTranslations()
  const { initialPhotos, initialTotal, initialAlbums } = useArchiveContext()
  const { sidebarOpen, setSidebarOpen, refreshAlbums } = useApp()
  const { isAdmin, checkingAuth } = useRequireAdmin({ redirectTo: null })
  const [archivedAlbums, setArchivedAlbums] = useState<AlbumVo[]>(initialAlbums || [])

  const {
    photos,
    totalCount,
    masonryKey,
    loadMorePhotos,
    silentRefresh,
    removePhotos,
    updatePhoto,
    hasMore,
    loadingMore,
    loadMoreError,
    retryLoadMore,
    updatePhotos,
    setPhotos,
  } = usePhotoList(
    {
      visibility: PhotoVisibilityEnum.ARCHIVED,
      sortBy: "takenTime",
      sortOrder: "desc",
      shuffle: false,
    },
    PHOTO_LIST_PAGE_SIZE,
    initialPhotos,
    initialTotal
  )

  // Listen for background catalog changes and update archived items seamlessly
  useEffect(() => {
    const handleAlbumSync = () => {
      albumList({ isArchived: 1 }, true)
        .then((fresh) => {
          setArchivedAlbums(fresh)
        })
        .catch((err) => {
          console.error("Failed to reload archived albums:", err)
        })
    }

    const handlePhotoSync = () => {
      silentRefresh()
    }

    window.addEventListener("naypict:album-changed", handleAlbumSync)
    window.addEventListener("naypict:photo-changed", handlePhotoSync)

    return () => {
      window.removeEventListener("naypict:album-changed", handleAlbumSync)
      window.removeEventListener("naypict:photo-changed", handlePhotoSync)
    }
  }, [silentRefresh])

  const [modelPhotoIndex, setModelPhotoIndex] = useState(0)
  const [showPhotoViewer, setShowPhotoViewer] = useState(false)
  const [albumDialogOpen, setAlbumDialogOpen] = useState(false)
  const [albumPhotoIds, setAlbumPhotoIds] = useState<string[]>([])

  useEffect(() => {
    const previousScrollRestoration = window.history.scrollRestoration
    window.history.scrollRestoration = 'manual'
    window.scrollTo(0, 0)
    return () => {
      window.history.scrollRestoration = previousScrollRestoration
    }
  }, [])

  const initialDeepLinkHandledRef = useRef(false)

  useEffect(() => {
    if (typeof window === 'undefined' || initialDeepLinkHandledRef.current) return
    const targetPhotoId = new URLSearchParams(window.location.search).get('photoId')
    if (!targetPhotoId) return

    initialDeepLinkHandledRef.current = true
    const existingIndex = photos.findIndex((p) => p.photoId === targetPhotoId)
    if (existingIndex !== -1) {
      queueMicrotask(() => {
        setModelPhotoIndex(existingIndex)
        setShowPhotoViewer(true)
      })
      return
    }

    photoList({ photoIds: [targetPhotoId], size: 1, visibility: PhotoVisibilityEnum.ARCHIVED })
      .then((res) => {
        if (res?.list && res.list.length > 0) {
          setPhotos((prev) => {
            if (prev.some((p) => p.photoId === targetPhotoId)) return prev
            return [res.list[0], ...prev]
          })
          setModelPhotoIndex(0)
          setShowPhotoViewer(true)
        }
      })
      .catch((err) => {
        console.error("Failed to fetch photo for deep link in archive:", err)
      })
  }, [photos, setPhotos])

  const openPhoto = useCallback((index: number) => {
    setModelPhotoIndex(index)
    setShowPhotoViewer(true)
  }, [])

  const closePhoto = useCallback(() => {
    setShowPhotoViewer(false)
    removePhotoIdFromUrl()
  }, [])

  const recyclePhotos = useCallback((photoIds: string[]) => {
    if (!photoIds || !photoIds.length) return
    photoRecycle({ photoIds })
      .then(() => {
        removePhotos(photoIds)
        toast.success(t("photos.recycled") || "Moved to trash")
        emitCatalogSync("photo")
      })
      .catch((err) => {
        console.error("Failed to recycle photos:", err)
      })
  }, [removePhotos, t])

  const openAlbumDialog = useCallback((photoIds: string[]) => {
    setAlbumPhotoIds(photoIds)
    setAlbumDialogOpen(true)
  }, [])

  const initialAlbumIds = useMemo(() => {
    if (albumPhotoIds.length === 1) {
      const p = photos.find((photo) => photo.photoId === albumPhotoIds[0])
      return p?.albums?.map((a) => a.albumId) ?? []
    }
    return []
  }, [albumPhotoIds, photos])

  async function changePhotoAlbum(albumIds: string[]) {
    if (!albumPhotoIds.length) return

    const addedAlbumIds = albumIds.filter((id: string) => !initialAlbumIds.includes(id))
    const removedAlbumIds = initialAlbumIds.filter((id: string) => !albumIds.includes(id))

    try {
      const tasks: Promise<unknown>[] = []
      if (addedAlbumIds.length > 0) {
        tasks.push(albumAddPhoto({ albumIds: addedAlbumIds, photoIds: albumPhotoIds }))
      }
      if (removedAlbumIds.length > 0) {
        for (const remAlbumId of removedAlbumIds) {
          tasks.push(albumRemovePhoto({ albumId: remAlbumId, photoIds: albumPhotoIds }))
        }
      }
      await Promise.all(tasks)
      toast.success(t("albums.updated") || "Albums updated")
      refreshAlbums()
      emitCatalogSync("all")
    } catch (err) {
      console.error("Failed to update photo albums:", err)
    }
  }

  const unarchiveAlbum = useCallback((album: AlbumVo) => {
    albumUnarchive({ albumId: album.albumId })
      .then(() => {
        setArchivedAlbums((prev) => prev.filter((a) => a.albumId !== album.albumId))
        toast.success(`Restored "${album.name}" from archive`)
        refreshAlbums()
        emitCatalogSync("all")
      })
      .catch((err) => {
        console.error("Failed to unarchive album:", err)
        toast.error("Failed to restore album from archive.")
      })
  }, [refreshAlbums])

  const deleteArchivedAlbum = useCallback((album: AlbumVo) => {
    albumDelete({ albumId: album.albumId })
      .then(() => {
        setArchivedAlbums((prev) => prev.filter((a) => a.albumId !== album.albumId))
        toast.success(`Deleted "${album.name}"`)
        refreshAlbums()
        emitCatalogSync("all")
      })
      .catch((err) => {
        console.error("Failed to delete album:", err)
        toast.error("Failed to delete album.")
      })
  }, [refreshAlbums])

  if (checkingAuth) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-background">
        <Loader2 className="size-8 animate-spin text-primary" />
      </div>
    )
  }

  if (!isAdmin) {
    return (
      <SidebarProvider open={sidebarOpen} onOpenChange={setSidebarOpen}>
        <AppSidebar />
        <SidebarInset>
          <main id="main-content" className="flex h-[80vh] flex-col items-center justify-center gap-3 text-center px-4">
            <ShieldAlert className="size-12 text-muted-foreground" />
            <h2 className="text-xl font-bold">Admin Access Required</h2>
            <p className="text-sm text-muted-foreground max-w-sm">
              The Archive area is restricted to gallery administrators.
            </p>
          </main>
        </SidebarInset>
      </SidebarProvider>
    )
  }

  return (
    <>
      <SidebarProvider open={sidebarOpen} onOpenChange={setSidebarOpen}>
        <AppSidebar />
        <SidebarInset>
          <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center justify-between gap-2 bg-background/95 border-b transition-[width,height] ease-linear">
            <div className="flex min-w-0 items-center gap-2 px-4">
              <SidebarTrigger className="-ml-1" />
              <Separator
                orientation="vertical"
                className="mr-2 data-vertical:h-4 data-vertical:self-auto"
              />
              <Breadcrumb>
                <BreadcrumbList>
                  <BreadcrumbItem>
                    <BreadcrumbPage className="flex items-center gap-1.5">
                      <Archive className="size-4 text-amber-700 dark:text-amber-400" />
                      <span>{t("archive.title") || "Archive"}</span>
                    </BreadcrumbPage>
                  </BreadcrumbItem>
                </BreadcrumbList>
              </Breadcrumb>
            </div>
          </header>

          <main id="main-content" className="px-3 md:pl-3 md:pr-2 pb-24 md:pb-12 pt-3">
            {isBrowser ? (
              archivedAlbums.length === 0 && photos.length === 0 ? (
                <div className="flex h-[60vh] flex-col items-center justify-center gap-3 text-center px-4">
                  <div className="size-16 rounded-3xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center">
                    <Archive className="size-8 text-amber-700 dark:text-amber-400" />
                  </div>
                  <h3 className="text-lg font-bold">{t("archive.emptyTitle") || "No Archived Media"}</h3>
                  <p className="text-xs text-muted-foreground max-w-sm">
                    {t("archive.emptyDescription") || "Archived albums and individual photos hidden from the public gallery will appear here."}
                  </p>
                </div>
              ) : (
                <div className="space-y-8">
                  {archivedAlbums.length > 0 && (
                    <section className="space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <div className="flex size-7 items-center justify-center rounded-lg bg-amber-500/10 text-amber-700 dark:text-amber-400">
                            <FolderArchive className="size-4" />
                          </div>
                          <div>
                            <h2 className="text-base font-semibold tracking-tight flex items-center gap-2">
                              <span>{t("archive.albumsTitle") || "Archived Albums"}</span>
                              <span className="text-xs font-normal text-muted-foreground bg-muted px-2 py-0.5 rounded-full">
                                {archivedAlbums.length}
                              </span>
                            </h2>
                          </div>
                        </div>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3">
                        {archivedAlbums.map((album) => (
                          <AlbumCard
                            key={album.albumId}
                            data={album}
                            isArchived={true}
                            onUnarchive={isAdmin ? unarchiveAlbum : undefined}
                            onDelete={isAdmin ? deleteArchivedAlbum : undefined}
                          />
                        ))}
                      </div>
                    </section>
                  )}

                  {archivedAlbums.length > 0 && photos.length > 0 && (
                    <Separator className="my-6 opacity-60" />
                  )}

                  {photos.length > 0 && (
                    <section className="space-y-3">
                      <div className="flex items-center gap-2">
                        <div className="flex size-7 items-center justify-center rounded-lg bg-primary/10 text-primary">
                          <ImageIcon className="size-4" />
                        </div>
                        <h2 className="text-base font-semibold tracking-tight flex items-center gap-2">
                          <span>{t("archive.photosTitle") || "Archived Photos"}</span>
                          <span className="text-xs font-normal text-muted-foreground bg-muted px-2 py-0.5 rounded-full">
                            {photos.length}
                          </span>
                        </h2>
                      </div>
                      <PhotoMasonry
                        photos={photos}
                        resetKey={masonryKey}
                        onReachBottom={loadMorePhotos}
                        onPhotoOpen={openPhoto}
                        onPhotoDelete={recyclePhotos}
                        onAlbumOpen={openAlbumDialog}
                        onPhotosUpdated={isAdmin ? updatePhotos : undefined}
                      />
                      <GalleryBottomStatus
                        type="archive"
                        totalCount={totalCount}
                        loadedCount={photos.length}
                        hasMore={hasMore}
                        loadingMore={loadingMore}
                        loadMoreError={loadMoreError}
                        onReachBottom={loadMorePhotos}
                        onRetry={retryLoadMore}
                      />
                    </section>
                  )}
                </div>
              )
            ) : (
              <PhotoMasonrySkeleton photos={initialPhotos} />
            )}
          </main>
        </SidebarInset>
      </SidebarProvider>

      <PhotoViewer
        open={showPhotoViewer}
        index={modelPhotoIndex}
        photos={photos}
        onBack={closePhoto}
        onBrowserBack={closePhoto}
        onPhotoDelete={(photoId) => recyclePhotos([photoId])}
        onPhotoUpdate={updatePhoto}
        onAlbumOpen={openAlbumDialog}
      />

      <AlbumSelectDialog
        open={albumDialogOpen}
        onOpenChange={setAlbumDialogOpen}
        onAlbumSelect={changePhotoAlbum}
        initialSelectedAlbumIds={initialAlbumIds}
      />
    </>
  )
}
