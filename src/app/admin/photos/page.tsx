/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars */
'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import dynamic from 'next/dynamic'
import { toast } from 'sonner'
import {
  Archive,
  ArrowUpDown,
  Calendar,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  Compass,
  Download,
  Eye,
  EyeOff,
  Film,
  FolderOpen,
  FolderPlus,
  Globe,
  Grid,
  Image as ImageIcon,
  Images,
  LayoutGrid,
  List as ListIcon,
  Loader2,
  Lock,
  MapPin,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Shield,
  ShieldAlert,
  SlidersHorizontal,
  Table as TableIcon,
  Tag,
  Trash2,
  X,
  Ban,
} from 'lucide-react'

import { AppSidebar } from '@/components/layout/app-sidebar'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb'
import { Separator } from '@/components/ui/separator'
import {
  SidebarProvider,
  SidebarInset,
  SidebarTrigger,
} from '@/components/ui/sidebar'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

import { useApp } from '@/app/provider'
import { PhotoVisibilityEnum } from '@/server/enums/photo-enum'
import { type PhotoVo } from '@/server/entity/vo/photo'
import { photoBatchEdit, photoList, photoRecycle, photoInventoryStats, photoRotate } from '@/request/photo'
import { albumAddPhoto, albumRemovePhoto } from '@/request/album'
import { type AlbumAddPhotoResultVo } from '@/server/entity/vo/album'
import { useAlbumStore } from '@/store/album-store'
import { emitCatalogSync } from '@/lib/catalog-sync'
import { getEffectiveMediaDimensions } from '@/lib/media-orientation'
import { formatBytes } from '@/lib/utils'
import { MediaThumbnail } from '@/components/common/media-thumbnail'
import { formatPhotoTakenDate, formatRelativeTime, parseTime } from '@/lib/date'
import { decimalToDms } from '@/lib/geo'
import { useLocale } from 'next-intl'
import { AlertTriangle } from 'lucide-react'
import { AlertDialogDestructive } from '@/components/common/alert-destructive'
import { useRequireAdmin } from '@/hooks/use-require-admin'

// Dynamic components
const PhotoViewer = dynamic(
  () => import('@/components/photo/photo-viewer').then((mod) => mod.PhotoViewer),
  { ssr: false }
)

const PhotoBatchEditDialog = dynamic(
  () => import('@/components/photo/photo-batch-edit-dialog').then((mod) => mod.PhotoBatchEditDialog),
  { ssr: false }
)

const AlbumSelectDialog = dynamic(
  () => import('@/components/album/album-select-dialog').then((mod) => mod.AlbumSelectDialog),
  { ssr: false }
)

// Helper: Format date string YYYY-MM-DD cleanly using local date components
function formatSimpleDate(dateStr?: string | null) {
  if (!dateStr) return '—'
  const match = dateStr.trim().match(/^(\d{4})[:\-](\d{2})[:\-](\d{2})/)
  if (match) {
    return `${match[1]}-${match[2]}-${match[3]}`
  }
  const d = parseTime(dateStr)
  if (d && !isNaN(d.getTime())) {
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    return `${y}-${m}-${day}`
  }
  return dateStr
}

export default function AdminPhotosPage() {
  const locale = useLocale()
  const { sidebarOpen, setSidebarOpen, refreshAlbums } = useApp()
  const { isAdmin, checkingAuth } = useRequireAdmin({ redirectTo: null })

  // Data state
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [photos, setPhotos] = useState<PhotoVo[]>([])
  const [totalCount, setTotalCount] = useState<number>(0)
  const [stats, setStats] = useState<{
    total: number
    totalBytes: number
    publicPhotos: number
    albumOnlyPhotos: number
    archivedPhotos: number
    geotaggedPhotos: number
  } | null>(null)

  // Search & Filter state
  const [searchQuery, setSearchQuery] = useState<string>('')
  const [debouncedQuery, setDebouncedQuery] = useState<string>('')
  const [visibilityFilter, setVisibilityFilter] = useState<string>('all')
  const [mediaTypeFilter, setMediaTypeFilter] = useState<'all' | 'photo' | 'video'>('all')
  const [locationFilter, setLocationFilter] = useState<string>('all')
  const [sortBy, setSortBy] = useState<'takenTime' | 'createTime' | 'size' | 'name' | 'type'>('takenTime')
  const [sortOrder, setSortOrder] = useState<'desc' | 'asc'>('desc')
  const [viewMode, setViewMode] = useState<'table' | 'grid'>('table')

  // Selection state
  const [selectedIds, setSelectedIds] = useState<string[]>([])

  // Pagination state (50 items per page to prevent browser CPU/memory thrashing on large inventories)
  const [currentPage, setCurrentPage] = useState<number>(1)
  const pageSize = 50

  // Dialog & Viewer states
  const [viewerOpen, setViewerOpen] = useState(false)
  const [viewerIndex, setViewerIndex] = useState(0)
  const [batchEditDialogOpen, setBatchEditDialogOpen] = useState(false)
  const [batchEditIds, setBatchEditIds] = useState<string[]>([])
  const [albumDialogOpen, setAlbumDialogOpen] = useState(false)
  const [albumTargetIds, setAlbumTargetIds] = useState<string[]>([])
  const [recycleTarget, setRecycleTarget] = useState<PhotoVo | null>(null)
  const [recycleBatchOpen, setRecycleBatchOpen] = useState(false)

  // Pre-selected album IDs for targeted single photo
  const targetPhotoInitialAlbumIds = useMemo(() => {
    if (albumTargetIds.length === 1) {
      const targetPhoto = photos.find((p) => p.photoId === albumTargetIds[0])
      return targetPhoto?.albums?.map((a) => a.albumId) ?? []
    }
    return []
  }, [albumTargetIds, photos])

  // Debounce search query
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchQuery.trim())
    }, 300)
    return () => clearTimeout(timer)
  }, [searchQuery])

  // Fetch aggregated summary metrics
  const fetchStats = useCallback(async () => {
    if (checkingAuth || !isAdmin) return
    try {
      const data = await photoInventoryStats()
      if (data) {
        setStats(data)
      }
    } catch {}
  }, [checkingAuth, isAdmin])

  useEffect(() => {
    fetchStats()
  }, [fetchStats])

  // Reset to first page whenever search or filter criteria change
  useEffect(() => {
    setCurrentPage(1)
  }, [debouncedQuery, visibilityFilter, mediaTypeFilter, locationFilter, sortBy, sortOrder])

  // Fetch photos from server with server-side pagination
  const fetchPhotos = useCallback(async () => {
    if (checkingAuth || !isAdmin) return
    setLoading(true)
    setLoadError(null)

    try {
      const res = await photoList({
        size: pageSize,
        offset: (currentPage - 1) * pageSize,
        allowAllVisibility: true,
        keyword: debouncedQuery || undefined,
        visibility: visibilityFilter !== 'all' ? Number(visibilityFilter) : undefined,
        mediaType: mediaTypeFilter !== 'all' ? mediaTypeFilter : undefined,
        locationFilter: locationFilter !== 'all' ? (locationFilter as any) : undefined,
        sortBy,
        sortOrder,
      })

      setPhotos(res?.list || [])
      if (typeof res?.total === 'number') {
        setTotalCount(res.total)
      } else if (currentPage === 1) {
        setTotalCount(res?.list?.length || 0)
      }
    } catch (err: any) {
      console.error('Failed to fetch admin photo inventory:', err)
      setLoadError('Failed to load photo inventory. Please try again.')
      toast.error('Failed to load photo inventory.')
    } finally {
      setLoading(false)
    }
  }, [checkingAuth, isAdmin, currentPage, pageSize, debouncedQuery, visibilityFilter, mediaTypeFilter, locationFilter, sortBy, sortOrder])

  useEffect(() => {
    setSelectedIds([])
    fetchPhotos()
  }, [fetchPhotos])

  // Photos are accurately filtered on the server side across the full catalog
  const filteredPhotos = photos

  // Pagination calculations (server-side paginated photos)
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize))
  const paginatedPhotos = filteredPhotos

  // Summary Metrics calculations (efficient single-query SQL aggregation)
  const metrics = useMemo(() => {
    if (stats) {
      return {
        total: stats.total,
        totalBytes: formatBytes(stats.totalBytes),
        publicPhotos: stats.publicPhotos,
        albumOnlyPhotos: stats.albumOnlyPhotos,
        archivedPhotos: stats.archivedPhotos,
        geotaggedPhotos: stats.geotaggedPhotos,
      }
    }
    const total = totalCount || photos.length
    const totalBytes = photos.reduce((acc, p) => acc + (p.size || 0), 0)
    const publicPhotos = photos.filter((p) => p.visibility === PhotoVisibilityEnum.BOTH || p.visibility === PhotoVisibilityEnum.GALLERY_ONLY).length
    const albumOnlyPhotos = photos.filter((p) => p.visibility === PhotoVisibilityEnum.ALBUM_ONLY).length
    const archivedPhotos = photos.filter((p) => p.visibility === PhotoVisibilityEnum.ARCHIVED).length
    const geotaggedPhotos = photos.filter((p) => typeof p.latitude === 'number' && typeof p.longitude === 'number' && p.latitude !== 999).length

    return {
      total,
      totalBytes: formatBytes(totalBytes),
      publicPhotos,
      albumOnlyPhotos,
      archivedPhotos,
      geotaggedPhotos,
    }
  }, [stats, photos, totalCount])

  // Selection helpers (supports page selection or full selection)
  const isPageSelected = paginatedPhotos.length > 0 && paginatedPhotos.every((p) => selectedIds.includes(p.photoId))
  const isAllSelected = filteredPhotos.length > 0 && selectedIds.length === filteredPhotos.length

  const toggleSelectAll = () => {
    if (isPageSelected) {
      const pageIds = new Set(paginatedPhotos.map((p) => p.photoId))
      setSelectedIds((prev) => prev.filter((id) => !pageIds.has(id)))
    } else {
      const newSelected = new Set([...selectedIds, ...paginatedPhotos.map((p) => p.photoId)])
      setSelectedIds(Array.from(newSelected))
    }
  }

  const toggleSelect = (photoId: string) => {
    setSelectedIds((prev) =>
      prev.includes(photoId) ? prev.filter((id) => id !== photoId) : [...prev, photoId]
    )
  }

  // Open single/batch photo actions
  const handleOpenViewer = (photo: PhotoVo) => {
    const idx = filteredPhotos.findIndex((p) => p.photoId === photo.photoId)
    if (idx !== -1) {
      setViewerIndex(idx)
      setViewerOpen(true)
    }
  }

  const [rotatingPhotoId, setRotatingPhotoId] = useState<string | null>(null)

  const handleEditSingle = (photo: PhotoVo) => {
    setBatchEditIds([photo.photoId])
    setBatchEditDialogOpen(true)
  }

  const handleRotateSingle = async (photo: PhotoVo, angle = 90) => {
    if (rotatingPhotoId) return
    setRotatingPhotoId(photo.photoId)
    try {
      const updated = await photoRotate({ photoId: photo.photoId, angle, mode: 'delta' })
      setPhotos((prev) => prev.map((p) => (p.photoId === updated.photoId ? updated : p)))
      emitCatalogSync('photo')
      toast.success(`Rotated "${photo.name}" 90° and saved as default.`)
    } catch (err) {
      console.error('Failed to rotate media:', err)
      toast.error('Failed to rotate media.')
    } finally {
      setRotatingPhotoId(null)
    }
  }

  const handleEditSelected = () => {
    if (!selectedIds.length) return
    setBatchEditIds(selectedIds)
    setBatchEditDialogOpen(true)
  }

  const handleAddToAlbumSelected = (targetIds: string[]) => {
    setAlbumTargetIds(targetIds)
    setAlbumDialogOpen(true)
  }

  const handleRecycleSingle = (photo: PhotoVo) => {
    setRecycleTarget(photo)
  }

  const executeRecycleSingle = async (photo: PhotoVo) => {
    try {
      await photoRecycle({ photoIds: [photo.photoId] })
      setPhotos((prev) => prev.filter((p) => p.photoId !== photo.photoId))
      setTotalCount((prev) => Math.max(0, prev - 1))
      setSelectedIds((prev) => prev.filter((id) => id !== photo.photoId))
      toast.success(`"${photo.name}" moved to recycle bin.`)
    } catch {
      toast.error('Failed to recycle photo.')
    }
  }

  const handleRecycleSelected = () => {
    if (!selectedIds.length) return
    setRecycleBatchOpen(true)
  }

  const executeRecycleSelected = async () => {
    if (!selectedIds.length) return
    const count = selectedIds.length
    try {
      await photoRecycle({ photoIds: selectedIds })
      setPhotos((prev) => prev.filter((p) => !selectedIds.includes(p.photoId)))
      setTotalCount((prev) => Math.max(0, prev - count))
      setSelectedIds([])
      toast.success(`${count} photo(s) moved to recycle bin.`)
    } catch {
      toast.error('Failed to recycle selected photos.')
    }
  }

  const handleBatchVisibility = async (vis: number) => {
    if (!selectedIds.length) return
    try {
      await photoBatchEdit({
        photoIds: selectedIds,
        visibility: vis,
      })
      setPhotos((prev) =>
        prev.map((p) => (selectedIds.includes(p.photoId) ? { ...p, visibility: vis } : p))
      )
      setSelectedIds([])
      toast.success(`Updated visibility for ${selectedIds.length} photo(s).`)
    } catch {
      toast.error('Failed to update visibility.')
    }
  }

  const handleBatchSuccess = (ids: string[], updates: Partial<PhotoVo>) => {
    setPhotos((prev) =>
      prev.map((p) => (ids.includes(p.photoId) ? { ...p, ...updates } : p))
    )
    setSelectedIds([])
    fetchPhotos()
    fetchStats()
  }

  const handleAlbumSuccess = async (albumIds: string[]) => {
    if (!albumTargetIds.length) return

    const isSingle = albumTargetIds.length === 1
    const initialIds = isSingle ? targetPhotoInitialAlbumIds : []
    const addedAlbumIds = albumIds.filter((id) => !initialIds.includes(id))
    const removedAlbumIds = isSingle ? initialIds.filter((id) => !albumIds.includes(id)) : []

    // If nothing changed for a single photo, simply close dialog
    if (isSingle && addedAlbumIds.length === 0 && removedAlbumIds.length === 0) {
      setAlbumDialogOpen(false)
      setAlbumTargetIds([])
      return
    }

    try {
      let addResult: AlbumAddPhotoResultVo | null = null

      if (addedAlbumIds.length > 0) {
        addResult = await albumAddPhoto({ albumIds: addedAlbumIds, photoIds: albumTargetIds })
      }

      if (removedAlbumIds.length > 0) {
        for (const remAlbumId of removedAlbumIds) {
          await albumRemovePhoto({ albumId: remAlbumId, photoIds: albumTargetIds })
        }
      }

      // Optimistic update of local photos state so badges reflect changes instantly
      const allAlbums = useAlbumStore.getState().albums
      const selectedAlbumObjs = allAlbums
        .filter((a) => albumIds.includes(a.albumId))
        .map((a) => ({ albumId: a.albumId, name: a.name }))

      setPhotos((prev) =>
        prev.map((p) => {
          if (!albumTargetIds.includes(p.photoId)) return p

          if (isSingle) {
            return {
              ...p,
              albums: selectedAlbumObjs,
            }
          } else {
            const existing = p.albums ?? []
            const existingIds = new Set(existing.map((a) => a.albumId))
            const newlyAdded = selectedAlbumObjs.filter((a) => !existingIds.has(a.albumId))
            return {
              ...p,
              albums: [...existing, ...newlyAdded],
            }
          }
        })
      )

      if (isSingle) {
        if (addedAlbumIds.length > 0 && removedAlbumIds.length > 0) {
          toast.success('Updated album assignments for photo.')
        } else if (addedAlbumIds.length > 0) {
          toast.success(`Added photo to ${addedAlbumIds.length} album(s).`)
        } else if (removedAlbumIds.length > 0) {
          toast.success(`Removed photo from ${removedAlbumIds.length} album(s).`)
        }
      } else {
        if (addResult && addResult.addedCount > 0) {
          toast.success(`Added ${albumTargetIds.length} photo(s) to ${albumIds.length} album(s).`)
        } else if (addResult && addResult.alreadyInAlbumCount > 0 && addResult.addedCount === 0) {
          toast.info('Selected photo(s) are already in the chosen album(s).')
        } else {
          toast.success(`Updated album assignments for ${albumTargetIds.length} photo(s).`)
        }
      }

      setAlbumDialogOpen(false)
      setAlbumTargetIds([])
      setSelectedIds([])
      void refreshAlbums()
      emitCatalogSync('all')
      fetchPhotos()
      fetchStats()
    } catch {
      toast.error('Failed to update album assignments.')
    }
  }

  if (checkingAuth) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-background">
        <Loader2 className="size-8 animate-spin text-primary" />
      </div>
    )
  }

  if (!isAdmin) {
    return (
      <SidebarProvider defaultOpen={sidebarOpen} open={sidebarOpen} onOpenChange={setSidebarOpen}>
        <AppSidebar />
        <SidebarInset>
          <main id="main-content" className="flex h-screen items-center justify-center p-6 text-center">
            <div className="max-w-md space-y-3">
              <ShieldAlert className="size-12 text-destructive mx-auto" />
              <h2 className="text-xl font-bold">Access Restricted</h2>
              <p className="text-sm text-muted-foreground">
                Please sign in with an administrator account to view this page.
              </p>
            </div>
          </main>
        </SidebarInset>
      </SidebarProvider>
    )
  }

  return (
    <SidebarProvider defaultOpen={sidebarOpen} open={sidebarOpen} onOpenChange={setSidebarOpen}>
      <AppSidebar />
      <SidebarInset className="bg-background min-h-screen flex flex-col">
        {/* Top Navbar Header */}
        <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border/80 bg-background/95 px-4">
          <div className="flex items-center gap-2">
            <SidebarTrigger className="-ml-1" />
            <Separator orientation="vertical" className="mr-2 h-4" />
            <Breadcrumb>
              <BreadcrumbList>
                <BreadcrumbItem className="hidden md:block">
                  <span className="text-xs text-muted-foreground font-medium">System</span>
                </BreadcrumbItem>
                <BreadcrumbSeparator className="hidden md:block" />
                <BreadcrumbItem>
                  <BreadcrumbPage className="flex items-center gap-1.5 font-semibold text-xs text-foreground">
                    <Images className="size-3.5 text-primary" />
                    <span>Media Management</span>
                  </BreadcrumbPage>
                </BreadcrumbItem>
              </BreadcrumbList>
            </Breadcrumb>
          </div>

          {/* Right Action buttons */}
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setSelectedIds([])
                fetchPhotos()
                fetchStats()
              }}
              disabled={loading}
              className="h-10 sm:h-8 text-xs rounded-xl gap-1.5 border-border/80"
              title="Refresh media inventory"
            >
              <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Refresh</span>
            </Button>
          </div>
        </header>

        {/* Main Content Area */}
        <main id="main-content" className="flex-1 p-4 md:p-6 pb-24 md:pb-8 space-y-5 max-w-[1600px] w-full mx-auto">
          {/* Summary Metric Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-2xl bg-card border border-border/80 shadow-2xs space-y-1">
              <div className="flex items-center justify-between text-xs text-muted-foreground font-medium">
                <span>Total Inventory</span>
                <ImageIcon className="size-4 text-primary" />
              </div>
              <p className="text-xl font-bold text-foreground">
                {metrics.total.toLocaleString()}{' '}
                <span className="text-xs font-normal text-muted-foreground">items</span>
              </p>
              <p className="text-[11px] text-muted-foreground">Storage: {metrics.totalBytes}</p>
            </div>

            <div className="p-3.5 rounded-2xl bg-card border border-border/80 shadow-2xs space-y-1">
              <div className="flex items-center justify-between text-xs text-muted-foreground font-medium">
                <span>Public Gallery</span>
                <Globe className="size-4 text-emerald-700 dark:text-emerald-400" />
              </div>
              <p className="text-xl font-bold text-foreground">
                {metrics.publicPhotos.toLocaleString()}
              </p>
              <p className="text-[11px] text-emerald-700 dark:text-emerald-400">
                Visible to visitors
              </p>
            </div>

            <div className="p-3.5 rounded-2xl bg-card border border-border/80 shadow-2xs space-y-1">
              <div className="flex items-center justify-between text-xs text-muted-foreground font-medium">
                <span>Albums & Archive</span>
                <Archive className="size-4 text-amber-700 dark:text-amber-400" />
              </div>
              <p className="text-xl font-bold text-foreground">
                {metrics.albumOnlyPhotos + metrics.archivedPhotos}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {metrics.albumOnlyPhotos} album-only • {metrics.archivedPhotos} archived
              </p>
            </div>

            <div className="p-3.5 rounded-2xl bg-card border border-border/80 shadow-2xs space-y-1">
              <div className="flex items-center justify-between text-xs text-muted-foreground font-medium">
                <span>GPS Mapped</span>
                <MapPin className="size-4 text-sky-700 dark:text-sky-400" />
              </div>
              <p className="text-xl font-bold text-foreground">
                {metrics.geotaggedPhotos.toLocaleString()}
              </p>
              <p className="text-[11px] text-sky-700 dark:text-sky-400">
                Interactive Map ready
              </p>
            </div>
          </div>

          {/* Search, Filter, and View Mode Toolbar */}
          <div className="p-3.5 rounded-2xl bg-card border border-border/80 shadow-2xs space-y-3">
            <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
              {/* Search text input */}
              <div className="relative flex-1 min-w-[200px]">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
                <Input
                  type="text"
                  aria-label="Search media inventory"
                  placeholder="Search media"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-9 pr-9 text-xs h-10 sm:h-9 bg-muted/40 rounded-xl"
                />
                {searchQuery && (
                  <button
                    type="button"
                    aria-label="Clear search query"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 size-7 flex items-center justify-center text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </div>

              {/* View Switcher & Sort */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center rounded-xl bg-muted/40 p-0.5 border border-border/60">
                  <button
                    type="button"
                    onClick={() => setViewMode('table')}
                    className={`flex items-center gap-1 px-2.5 min-h-9 sm:min-h-8 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                      viewMode === 'table'
                        ? 'bg-background text-foreground shadow-2xs'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <TableIcon className="size-3.5" />
                    <span>Table</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('grid')}
                    className={`flex items-center gap-1 px-2.5 min-h-9 sm:min-h-8 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                      viewMode === 'grid'
                        ? 'bg-background text-foreground shadow-2xs'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <LayoutGrid className="size-3.5" />
                    <span>Grid</span>
                  </button>
                </div>

                <Select value={sortBy} onValueChange={(val: any) => setSortBy(val)}>
                  <SelectTrigger aria-label="Sort media by" className="w-36 text-xs h-10 sm:h-9 bg-muted/30 rounded-xl">
                    <SelectValue placeholder="Sort by" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="takenTime" className="text-xs">Date Taken</SelectItem>
                    <SelectItem value="createTime" className="text-xs">Upload Date</SelectItem>
                    <SelectItem value="type" className="text-xs">Media Type</SelectItem>
                    <SelectItem value="size" className="text-xs">File Size</SelectItem>
                    <SelectItem value="name" className="text-xs">File Name</SelectItem>
                  </SelectContent>
                </Select>

                <Button
                  variant="outline"
                  size="sm"
                  aria-label={sortOrder === 'desc' ? 'Switch to ascending order' : 'Switch to descending order'}
                  onClick={() => setSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'))}
                  className="h-10 sm:h-9 px-2.5 text-xs rounded-xl border-border/80"
                  title={sortOrder === 'desc' ? 'Descending Order' : 'Ascending Order'}
                >
                  <ArrowUpDown className="size-3.5" />
                  <span className="hidden sm:inline uppercase text-[10px] font-bold">
                    {sortOrder}
                  </span>
                </Button>
              </div>
            </div>

            {/* Filter Pills Bar */}
            <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-border/60">
              {/* Visibility Filter */}
              <div className="flex items-center gap-1.5 text-xs">
                <span className="text-muted-foreground font-medium text-[11px]">Visibility:</span>
                <Select value={visibilityFilter} onValueChange={setVisibilityFilter}>
                  <SelectTrigger aria-label="Filter visibility scope" className="h-9 sm:h-7 text-xs bg-muted/20 border-border/70 rounded-lg w-auto min-w-[110px]">
                    <SelectValue placeholder="All Scopes" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all" className="text-xs">All Scopes</SelectItem>
                    <SelectItem value={PhotoVisibilityEnum.BOTH.toString()} className="text-xs">Both (Public)</SelectItem>
                    <SelectItem value={PhotoVisibilityEnum.GALLERY_ONLY.toString()} className="text-xs">Gallery Only</SelectItem>
                    <SelectItem value={PhotoVisibilityEnum.ALBUM_ONLY.toString()} className="text-xs">Album Only</SelectItem>
                    <SelectItem value={PhotoVisibilityEnum.ARCHIVED.toString()} className="text-xs">Archived</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* Media Type Filter */}
              <div className="flex items-center gap-1.5 text-xs">
                <span className="text-muted-foreground font-medium text-[11px]">Media:</span>
                <Select value={mediaTypeFilter} onValueChange={(val: any) => setMediaTypeFilter(val)}>
                  <SelectTrigger aria-label="Filter media type" className="h-9 sm:h-7 text-xs bg-muted/20 border-border/70 rounded-lg w-auto min-w-[100px]">
                    <SelectValue placeholder="All Types" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all" className="text-xs">All Types</SelectItem>
                    <SelectItem value="photo" className="text-xs">Photos</SelectItem>
                    <SelectItem value="video" className="text-xs">Videos</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* Location Filter */}
              <div className="flex items-center gap-1.5 text-xs">
                <span className="text-muted-foreground font-medium text-[11px]">GPS:</span>
                <Select value={locationFilter} onValueChange={setLocationFilter}>
                  <SelectTrigger aria-label="Filter GPS status" className="h-9 sm:h-7 text-xs bg-muted/20 border-border/70 rounded-lg w-auto min-w-[100px]">
                    <SelectValue placeholder="All" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all" className="text-xs">All</SelectItem>
                    <SelectItem value="tagged" className="text-xs">Geotagged</SelectItem>
                    <SelectItem value="untagged" className="text-xs">Untagged</SelectItem>
                    <SelectItem value="ignored" className="text-xs">Ignored</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* Reset filter button if any active */}
              {(visibilityFilter !== 'all' || mediaTypeFilter !== 'all' || locationFilter !== 'all' || searchQuery) && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setVisibilityFilter('all')
                    setMediaTypeFilter('all')
                    setLocationFilter('all')
                    setSearchQuery('')
                  }}
                  className="h-9 sm:h-7 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                >
                  Reset Filters
                </Button>
              )}
            </div>
          </div>

          {/* Batch Floating Action Bar */}
          {selectedIds.length > 0 && (
            <div className="sticky top-16 z-20 flex flex-wrap items-center justify-between gap-3 p-3 rounded-2xl bg-primary text-primary-foreground shadow-xl animate-in fade-in slide-in-from-top-2 duration-200">
              <div className="flex items-center gap-2">
                <div className="size-5 rounded-md bg-primary-foreground/20 flex items-center justify-center font-bold text-xs">
                  {selectedIds.length}
                </div>
                <span className="text-xs font-semibold">
                  Photo{selectedIds.length > 1 ? 's' : ''} Selected
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setSelectedIds([])}
                  className="h-9 sm:h-7 px-2 text-[11px] text-primary-foreground/85 hover:text-primary-foreground hover:bg-primary-foreground/15"
                >
                  Deselect All
                </Button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={handleEditSelected}
                  className="h-10 sm:h-8 text-xs rounded-xl gap-1.5 font-semibold bg-background text-foreground hover:bg-muted shadow-xs"
                >
                  <Pencil className="size-3.5" />
                  <span>Batch Edit</span>
                </Button>

                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => handleAddToAlbumSelected(selectedIds)}
                  className="h-10 sm:h-8 text-xs rounded-xl gap-1.5 font-semibold bg-background text-foreground hover:bg-muted shadow-xs"
                >
                  <FolderPlus className="size-3.5" />
                  <span>Add to Album</span>
                </Button>

                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      className="h-10 sm:h-8 text-xs rounded-xl gap-1.5 font-semibold bg-background text-foreground hover:bg-muted shadow-xs"
                    >
                      <Eye className="size-3.5" />
                      <span>Set Visibility</span>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-52">
                    <DropdownMenuLabel className="text-xs font-semibold">Set Visibility Scope</DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={() => handleBatchVisibility(PhotoVisibilityEnum.BOTH)} className="text-xs">
                      Both Gallery & Albums (Public)
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => handleBatchVisibility(PhotoVisibilityEnum.GALLERY_ONLY)} className="text-xs">
                      Main Gallery Only
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => handleBatchVisibility(PhotoVisibilityEnum.ALBUM_ONLY)} className="text-xs">
                      Album Only (Hidden from Gallery)
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => handleBatchVisibility(PhotoVisibilityEnum.ARCHIVED)} className="text-xs text-amber-700 dark:text-amber-400">
                      Archive (Hidden Everywhere)
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>

                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  onClick={handleRecycleSelected}
                  className="h-10 sm:h-8 text-xs rounded-xl gap-1.5 font-semibold bg-rose-700 hover:bg-rose-600 text-white shadow-xs"
                >
                  <Trash2 className="size-3.5" />
                  <span>Recycle</span>
                </Button>
              </div>
            </div>
          )}

          {/* Photo Content: Table View vs Grid View */}
          {loading ? (
            <div className="py-20 flex flex-col items-center justify-center text-center space-y-3">
              <Loader2 className="size-8 animate-spin text-primary" />
              <p className="text-xs text-muted-foreground">Loading photo inventory...</p>
            </div>
          ) : loadError && filteredPhotos.length === 0 ? (
            <div className="py-20 flex flex-col items-center justify-center text-center space-y-3 rounded-2xl border border-destructive/30 bg-destructive/5 p-6">
              <AlertTriangle className="size-8 text-destructive" />
              <p className="text-sm font-medium text-destructive">{loadError}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={fetchPhotos}
                className="h-10 sm:h-8 gap-1.5 text-xs"
              >
                <RefreshCw className="size-3.5" />
                <span>Try Again</span>
              </Button>
            </div>
          ) : filteredPhotos.length === 0 ? (
            <div className="py-20 flex flex-col items-center justify-center text-center space-y-3 rounded-2xl border border-dashed border-border/80 bg-card/50">
              <div className="p-3 rounded-2xl bg-muted/60 text-muted-foreground">
                <Images className="size-8" />
              </div>
              <div>
                <h4 className="font-bold text-sm text-foreground">No Media Found</h4>
                <p className="text-xs text-muted-foreground mt-1 max-w-sm">
                  {searchQuery
                    ? `No media matched your search term "${searchQuery}".`
                    : 'No media matches the selected filter criteria.'}
                </p>
              </div>
            </div>
          ) : viewMode === 'table' ? (
            /* High-Density Informative Table View */
            <div className="rounded-2xl border border-border/80 bg-card overflow-hidden shadow-2xs">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-muted/40 border-b border-border/80 text-muted-foreground font-semibold">
                    <tr>
                      <th className="py-3 px-2 w-10 text-center">
                        <button
                          type="button"
                          aria-label="Select all media items on page"
                          onClick={toggleSelectAll}
                          className="size-10 sm:size-7 inline-flex items-center justify-center rounded-md cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span
                            className={`size-4 rounded border flex items-center justify-center transition-colors ${
                              isPageSelected
                                ? 'bg-primary border-primary text-primary-foreground'
                                : 'border-muted-foreground/40 bg-background'
                            }`}
                          >
                            {isPageSelected && <Check className="size-3 stroke-[3]" />}
                          </span>
                        </button>
                      </th>
                      <th className="py-3 px-3 min-w-[220px]">Photo & Name</th>
                      <th className="py-3 px-3">Visibility Scope</th>
                      <th className="py-3 px-3">Albums</th>
                      <th className="py-3 px-3">Date Taken</th>
                      <th className="py-3 px-3">GPS Location</th>
                      <th className="py-3 px-3">Storage</th>
                      <th className="py-3 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {paginatedPhotos.map((photo) => {
                      const isSelected = selectedIds.includes(photo.photoId)

                      return (
                        <tr
                          key={photo.photoId}
                          className={`group hover:bg-muted/30 transition-colors ${
                            isSelected ? 'bg-primary/5' : ''
                          }`}
                        >
                          {/* Selection Checkbox */}
                          <td className="py-2 px-2 text-center">
                            <button
                              type="button"
                              aria-label={`Select ${photo.name}`}
                              onClick={() => toggleSelect(photo.photoId)}
                              className="size-10 sm:size-7 inline-flex items-center justify-center rounded-md cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              <span
                                className={`size-4 rounded border flex items-center justify-center transition-colors ${
                                  isSelected
                                    ? 'bg-primary border-primary text-primary-foreground'
                                    : 'border-muted-foreground/40 bg-background group-hover:border-primary/60'
                                }`}
                              >
                                {isSelected && <Check className="size-3 stroke-[3]" />}
                              </span>
                            </button>
                          </td>

                          {/* Thumbnail & Photo Details */}
                          <td className="py-2.5 px-3">
                            <div className="flex items-center gap-3 min-w-0">
                              <button
                                type="button"
                                aria-label={`Preview ${photo.name}`}
                                onClick={() => handleOpenViewer(photo)}
                                className="cursor-pointer group-hover:ring-2 group-hover:ring-primary/40 rounded-xl transition-all shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                              >
                                <MediaThumbnail
                                  photo={photo}
                                  src={photo.thumbnail}
                                  previewSrc={photo.preview}
                                  videoSrc={photo.key}
                                  thumbHash={photo.thumbHash}
                                  type={photo.type}
                                  typeDesc={photo.typeDesc}
                                  rotation={photo.rotation}
                                  showVideoBadge="label"
                                  className="size-11 rounded-xl border border-border/60"
                                  imgClassName="group-hover:scale-105 transition-transform"
                                />
                              </button>

                              <div className="min-w-0 space-y-0.5">
                                <button
                                  type="button"
                                  onClick={() => handleOpenViewer(photo)}
                                  className="font-semibold text-xs text-foreground truncate cursor-pointer hover:text-primary transition-colors max-w-[200px] block text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-xs"
                                  title={photo.name}
                                >
                                  {photo.name}
                                </button>
                                <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground tabular-nums">
                                  <span className="uppercase px-1 rounded bg-muted/60 font-bold">
                                    {photo.typeDesc || 'IMG'}
                                  </span>
                                  <span>{formatBytes(photo.size)}</span>
                                  {photo.width && photo.height && (() => {
                                    const eff = getEffectiveMediaDimensions(photo)
                                    return (
                                      <span className="tabular-nums">
                                        • {eff.width}×{eff.height}
                                        {photo.type?.startsWith('video/') && photo.rotation ? ` (${photo.rotation}°)` : ''}
                                      </span>
                                    )
                                  })()}
                                </div>
                              </div>
                            </div>
                          </td>

                          {/* Visibility Badge */}
                          <td className="py-2.5 px-3">
                            {photo.visibility === PhotoVisibilityEnum.BOTH && (
                              <Badge variant="outline" className="text-[10px] px-2 py-0.5 rounded-md border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 font-medium">
                                Both (Public)
                              </Badge>
                            )}
                            {photo.visibility === PhotoVisibilityEnum.GALLERY_ONLY && (
                              <Badge variant="outline" className="text-[10px] px-2 py-0.5 rounded-md border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-400 font-medium">
                                Gallery Only
                              </Badge>
                            )}
                            {photo.visibility === PhotoVisibilityEnum.ALBUM_ONLY && (
                              <Badge variant="outline" className="text-[10px] px-2 py-0.5 rounded-md border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400 font-medium">
                                Album Only
                              </Badge>
                            )}
                            {photo.visibility === PhotoVisibilityEnum.ARCHIVED && (
                              <Badge variant="outline" className="text-[10px] px-2 py-0.5 rounded-md border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-400 font-medium">
                                Archived
                              </Badge>
                            )}
                          </td>

                          {/* Albums Tag List */}
                          <td className="py-2.5 px-3">
                            <button
                              type="button"
                              onClick={() => handleAddToAlbumSelected([photo.photoId])}
                              className="group/album text-left w-full hover:opacity-85 transition-opacity min-h-8 cursor-pointer"
                              title="Click to manage albums for this photo"
                            >
                              {photo.albums && photo.albums.length > 0 ? (
                                <div className="flex flex-wrap gap-1 max-w-[150px]">
                                  {photo.albums.map((alb) => (
                                    <Badge
                                      key={alb.albumId}
                                      variant="secondary"
                                      className="text-[10px] px-1.5 py-0 rounded bg-muted/60 hover:bg-muted font-normal truncate max-w-[120px] transition-colors"
                                      title={alb.name}
                                    >
                                      {alb.name}
                                    </Badge>
                                  ))}
                                </div>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors group-hover/album:underline">
                                  <FolderPlus className="size-3 text-primary" />
                                  <span>Assign</span>
                                </span>
                              )}
                            </button>
                          </td>

                          {/* Date Taken */}
                          <td className="py-2.5 px-3">
                            {photo.takenTime ? (
                              <div className="space-y-0.5 text-xs text-foreground">
                                <p className="font-medium">{formatSimpleDate(photo.takenTime)}</p>
                                <p className="text-[10px] text-muted-foreground">{formatRelativeTime(photo.takenTime, locale)}</p>
                              </div>
                            ) : (
                              <span className="text-[11px] text-muted-foreground/75">Unknown</span>
                            )}
                          </td>

                          {/* GPS Coordinates */}
                          <td className="py-2.5 px-3">
                            {photo.isLocationIgnored || photo.latitude === 999 ? (
                              <Badge variant="outline" className="text-[10px] px-1.5 py-0.5 rounded-md border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400">
                                Ignored
                              </Badge>
                            ) : typeof photo.latitude === 'number' && typeof photo.longitude === 'number' ? (
                              <span
                                className="inline-flex items-center gap-1 text-[10px] tabular-nums text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded border border-emerald-500/20 max-w-[140px] truncate"
                                title={`${photo.latitude}, ${photo.longitude}`}
                              >
                                <MapPin className="size-3 text-emerald-700 dark:text-emerald-400 shrink-0" />
                                <span className="truncate">{decimalToDms(photo.latitude, photo.longitude)}</span>
                              </span>
                            ) : (
                              <span className="text-[11px] text-muted-foreground/75">None</span>
                            )}
                          </td>

                          {/* Storage Provider */}
                          <td className="py-2.5 px-3">
                            <span className="text-[11px] text-muted-foreground font-medium">
                              {photo.storageName || photo.storageTypeDesc || 'Object Storage'}
                            </span>
                          </td>

                          {/* Row Action Buttons */}
                          <td className="py-2.5 px-3 text-right">
                            <div className="flex items-center justify-end gap-1">
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                aria-label={`Rotate ${photo.name} 90 degrees`}
                                disabled={Boolean(rotatingPhotoId)}
                                onClick={() => handleRotateSingle(photo, 90)}
                                className="size-9 sm:size-7 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted"
                                title="Rotate 90° & Save Default"
                              >
                                {rotatingPhotoId === photo.photoId ? (
                                  <Loader2 className="size-3.5 animate-spin stroke-[1.5]" />
                                ) : (
                                  <RotateCw className="size-3.5 stroke-[1.5]" />
                                )}
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                aria-label={`Edit metadata for ${photo.name}`}
                                onClick={() => handleEditSingle(photo)}
                                className="size-9 sm:size-7 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted"
                                title="Edit Metadata"
                              >
                                <Pencil className="size-3.5" />
                              </Button>

                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                aria-label={`Add ${photo.name} to album`}
                                onClick={() => handleAddToAlbumSelected([photo.photoId])}
                                className="size-9 sm:size-7 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted"
                                title="Add to Album"
                              >
                                <FolderPlus className="size-3.5" />
                              </Button>

                              <a
                                href={`/api/photo/download/${photo.photoId}`}
                                download={photo.name}
                                aria-label={`Download ${photo.name}`}
                                className="inline-flex items-center justify-center size-9 sm:size-7 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer"
                                title="Download Original Media"
                              >
                                <Download className="size-3.5" />
                              </a>

                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                aria-label={`Move ${photo.name} to trash`}
                                onClick={() => handleRecycleSingle(photo)}
                                className="size-9 sm:size-7 rounded-lg text-muted-foreground hover:text-rose-700 dark:hover:text-rose-400 hover:bg-rose-500/10"
                                title="Move to Recycle Bin"
                              >
                                <Trash2 className="size-3.5" />
                              </Button>
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            /* Visual Grid Cards View */
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3">
              {paginatedPhotos.map((photo) => {
                const isSelected = selectedIds.includes(photo.photoId)

                return (
                  <div
                    key={photo.photoId}
                    className={`group relative rounded-xl overflow-hidden border bg-card transition-colors duration-150 ${
                      isSelected
                        ? 'border-primary ring-2 ring-primary/30'
                        : 'border-border/80 hover:border-foreground/30'
                    }`}
                  >
                    {/* Photo Visual Box */}
                    <div className="relative aspect-square">
                      <button
                        type="button"
                        aria-label={`Preview ${photo.name}`}
                        onClick={() => handleOpenViewer(photo)}
                        className="block size-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <MediaThumbnail
                          photo={photo}
                          src={photo.thumbnail}
                          previewSrc={photo.preview}
                          videoSrc={photo.key}
                          thumbHash={photo.thumbHash}
                          type={photo.type}
                          typeDesc={photo.typeDesc}
                          rotation={photo.rotation}
                          showVideoBadge="label"
                          className="size-full"
                          imgClassName="group-hover:opacity-95 transition-opacity duration-150"
                        />
                      </button>

                      {/* Top Badges Overlay */}
                      <div className="absolute top-1.5 left-1.5 right-1.5 z-10 flex items-center justify-between pointer-events-none">
                        <button
                          type="button"
                          aria-label={`Select ${photo.name}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            toggleSelect(photo.photoId)
                          }}
                          className="size-9 sm:size-7 -ml-1 -mt-1 flex items-center justify-center rounded-md pointer-events-auto cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span
                            className={`size-5 rounded-md border flex items-center justify-center transition-colors shadow-xs ${
                              isSelected
                                ? 'bg-primary border-primary text-primary-foreground'
                                : 'border-white/85 bg-black/55 text-transparent hover:border-white'
                            }`}
                          >
                            <Check className="size-3 stroke-[3]" />
                          </span>
                        </button>

                        <div className="flex items-center gap-1">
                          {photo.visibility === PhotoVisibilityEnum.ARCHIVED && (
                            <span className="px-1.5 py-0.5 rounded-md bg-black/80 text-rose-300 font-bold text-[10px] border border-rose-500/30">
                              Archive
                            </span>
                          )}
                          {photo.visibility === PhotoVisibilityEnum.ALBUM_ONLY && (
                            <span className="px-1.5 py-0.5 rounded-md bg-black/80 text-amber-300 font-bold text-[10px] border border-amber-500/30">
                              Album
                            </span>
                          )}
                          {photo.albums && photo.albums.length > 0 && (
                            <button
                              type="button"
                              aria-label={`Manage albums for ${photo.name}`}
                              onClick={(e) => {
                                e.stopPropagation()
                                handleAddToAlbumSelected([photo.photoId])
                              }}
                              className="pointer-events-auto px-1.5 py-0.5 rounded-md bg-black/80 text-sky-300 hover:text-sky-200 font-medium text-[10px] border border-sky-500/30 hover:bg-black/95 transition-colors truncate max-w-[100px] cursor-pointer"
                              title={`Albums: ${photo.albums.map((a) => a.name).join(', ')} (click to manage)`}
                            >
                              {photo.albums.length === 1 ? photo.albums[0].name : `${photo.albums.length} albums`}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Card Info Footer */}
                    <div className="p-2.5 space-y-1">
                      <p className="font-semibold text-xs text-foreground truncate" title={photo.name}>
                        {photo.name}
                      </p>
                      <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                        <span>{formatBytes(photo.size)}</span>
                        {photo.takenTime ? (
                          <span>{formatSimpleDate(photo.takenTime)}</span>
                        ) : (
                          <span className="uppercase">{photo.typeDesc || 'IMG'}</span>
                        )}
                      </div>

                      {/* Action quick buttons */}
                      <div className="pt-1.5 flex items-center justify-end gap-1 border-t border-border/50">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={`Rotate ${photo.name} 90 degrees`}
                          disabled={Boolean(rotatingPhotoId)}
                          onClick={() => handleRotateSingle(photo, 90)}
                          className="size-9 sm:size-7 rounded-md text-muted-foreground hover:text-foreground"
                          title="Rotate 90° & Save Default"
                        >
                          {rotatingPhotoId === photo.photoId ? (
                            <Loader2 className="size-3.5 animate-spin stroke-[1.5]" />
                          ) : (
                            <RotateCw className="size-3.5 stroke-[1.5]" />
                          )}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={`Manage albums for ${photo.name}`}
                          onClick={() => handleAddToAlbumSelected([photo.photoId])}
                          className="size-9 sm:size-7 rounded-md text-muted-foreground hover:text-foreground"
                          title="Manage Albums"
                        >
                          <FolderPlus className="size-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={`Edit ${photo.name}`}
                          onClick={() => handleEditSingle(photo)}
                          className="size-9 sm:size-7 rounded-md text-muted-foreground hover:text-foreground"
                          title="Edit"
                        >
                          <Pencil className="size-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={`Move ${photo.name} to trash`}
                          onClick={() => handleRecycleSingle(photo)}
                          className="size-9 sm:size-7 rounded-md text-muted-foreground hover:text-rose-700 dark:hover:text-rose-400"
                          title="Recycle"
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {/* Inventory Count & Pagination Footer */}
          {!loading && filteredPhotos.length > 0 && (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-muted-foreground pt-4 pb-8 border-t border-border/60">
              <div className="flex items-center gap-2">
                <span className="font-medium tabular-nums">
                  Showing {(currentPage - 1) * pageSize + 1}–{Math.min(currentPage * pageSize, totalCount || filteredPhotos.length)} of {totalCount || filteredPhotos.length} media items
                </span>
                {selectedIds.length > 0 && (
                  <span className="text-primary font-medium">
                    • {selectedIds.length} item(s) selected
                  </span>
                )}
              </div>

              {totalPages > 1 && (
                <div className="flex items-center gap-1.5">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    disabled={currentPage <= 1}
                    className="h-10 sm:h-8 text-xs rounded-xl"
                  >
                    Previous
                  </Button>

                  <div className="flex items-center gap-1 px-2 tabular-nums text-xs text-foreground font-semibold">
                    <span>{currentPage}</span>
                    <span className="text-muted-foreground font-normal">/</span>
                    <span className="text-muted-foreground font-normal">{totalPages}</span>
                  </div>

                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                    disabled={currentPage >= totalPages}
                    className="h-10 sm:h-8 text-xs rounded-xl"
                  >
                    Next
                  </Button>
                </div>
              )}
            </div>
          )}
        </main>
      </SidebarInset>

      {/* Lightbox Photo Viewer */}
      {viewerOpen && (
        <PhotoViewer
          open={viewerOpen}
          photos={filteredPhotos}
          index={viewerIndex}
          onBack={() => setViewerOpen(false)}
          onPhotoDelete={(photoId: string) => {
            setPhotos((prev) => prev.filter((p) => p.photoId !== photoId))
            setTotalCount((prev) => Math.max(0, prev - 1))
            setSelectedIds((prev) => prev.filter((id) => id !== photoId))
          }}
          onPhotoUpdate={(updated: PhotoVo) => {
            setPhotos((prev) =>
              prev.map((p) => (p.photoId === updated.photoId ? { ...p, ...updated } : p))
            )
          }}
        />
      )}

      {/* Batch Metadata Edit Dialog */}
      {batchEditDialogOpen && (
        <PhotoBatchEditDialog
          open={batchEditDialogOpen}
          onOpenChange={(next) => {
            setBatchEditDialogOpen(next)
            if (!next) setBatchEditIds([])
          }}
          photoIds={batchEditIds}
          initialName={batchEditIds.length === 1 ? photos.find((p) => p.photoId === batchEditIds[0])?.name : undefined}
          initialTakenTime={batchEditIds.length === 1 ? photos.find((p) => p.photoId === batchEditIds[0])?.takenTime : undefined}
          onSuccess={handleBatchSuccess}
        />
      )}

      {/* Add to Album Dialog */}
      {albumDialogOpen && (
        <AlbumSelectDialog
          open={albumDialogOpen}
          onOpenChange={(next) => {
            setAlbumDialogOpen(next)
            if (!next) setAlbumTargetIds([])
          }}
          initialSelectedAlbumIds={targetPhotoInitialAlbumIds}
          onAlbumSelect={handleAlbumSuccess}
        />
      )}

      <AlertDialogDestructive
        open={recycleTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRecycleTarget(null)
        }}
        title="Move Media to Trash?"
        description={
          recycleTarget
            ? `Move "${recycleTarget.name}" to the recycle bin? You can restore it from Trash later.`
            : ''
        }
        confirmText="Move to Trash"
        onConfirm={() => {
          const target = recycleTarget
          setRecycleTarget(null)
          if (target) {
            void executeRecycleSingle(target)
          }
        }}
      />

      <AlertDialogDestructive
        open={recycleBatchOpen}
        onOpenChange={setRecycleBatchOpen}
        title="Move Selected Items to Trash?"
        description={`Move ${selectedIds.length} selected item(s) to the recycle bin? You can restore them from Trash later.`}
        confirmText="Move to Trash"
        onConfirm={() => {
          setRecycleBatchOpen(false)
          void executeRecycleSelected()
        }}
      />
    </SidebarProvider>
  )
}
