'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import dynamic from 'next/dynamic'
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
} from '@/components/ui/breadcrumb'
import { Separator } from '@/components/ui/separator'
import {
  SidebarProvider,
  SidebarInset,
  SidebarTrigger,
} from '@/components/ui/sidebar'
import { AppSidebar } from '@/components/layout/app-sidebar'
import { Button } from '@/components/ui/button'
import { useApp } from '@/app/provider'
import { useRequireAdmin } from '@/hooks/use-require-admin'
import { AlertDialogDestructive } from '@/components/common/alert-destructive'
import { PullToRefresh } from '@/components/ui/pull-to-refresh'
import { commentAdminList, commentDelete, commentDeleteReply, commentReply } from '@/request/comment'
import { photoList } from '@/request/photo'
import { type CommentAdminVo } from '@/server/entity/vo/comment'
import { type PhotoVo } from '@/server/entity/vo/photo'
import {
  AlertTriangle,
  CornerDownRight,
  Loader2,
  MessageSquare,
  MessageSquareReply,
  Pencil,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
  ExternalLink,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react'
import { toast } from 'sonner'
import { useLocale } from 'next-intl'
import { MediaThumbnail } from '@/components/common/media-thumbnail'
import { formatRelativeTime } from '@/lib/date'

const PhotoViewer = dynamic(
  () => import('@/components/photo/photo-viewer').then((mod) => mod.PhotoViewer),
  { ssr: false }
)

export default function CommentsManagementPage() {
  const router = useRouter()
  const locale = useLocale()
  const { sidebarOpen, setSidebarOpen } = useApp()
  const { isAdmin, checkingAuth } = useRequireAdmin({ redirectTo: null })

  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [isInitialized, setIsInitialized] = useState(false)
  const [comments, setComments] = useState<CommentAdminVo[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [pageSize] = useState(15)

  // Filters
  const [keyword, setKeyword] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'unreplied' | 'replied'>('all')

  // Reply editing state (commentId -> current text)
  const [replyingCommentId, setReplyingCommentId] = useState<string | null>(null)
  const [replyText, setReplyText] = useState('')
  const [submittingReply, setSubmittingReply] = useState(false)
  const [deletingCommentId, setDeletingCommentId] = useState<string | null>(null)
  const [confirmAction, setConfirmAction] = useState<{ type: 'comment' | 'reply'; commentId: string } | null>(null)

  // Photo viewer modal state
  const [viewerOpen, setViewerOpen] = useState(false)
  const [viewerPhotos, setViewerPhotos] = useState<PhotoVo[]>([])
  const [viewerIndex, setViewerIndex] = useState(0)

  // Fetch comments on mount and filter changes
  useEffect(() => {
    let isMounted = true
    if (checkingAuth || !isAdmin) {
      return
    }
    setLoading(true)
    setLoadError(null)

    commentAdminList({
      page,
      size: pageSize,
      keyword: searchQuery.trim() || undefined,
      status: statusFilter,
    })
      .then((res) => {
        if (isMounted) {
          setComments(res?.list || [])
          setTotal(res?.total || 0)
        }
      })
      .catch((err) => {
        if (isMounted) {
          console.error('Failed to load comments for admin:', err)
          setLoadError('Failed to load comments. Please try again.')
          toast.error('Failed to load comments.')
        }
      })
      .finally(() => {
        if (isMounted) {
          setLoading(false)
          setIsInitialized(true)
        }
      })

    return () => {
      isMounted = false
    }
  }, [checkingAuth, isAdmin, page, pageSize, searchQuery, statusFilter])

  // Manual refresh handler
  const handleRefresh = () => {
    setLoading(true)
    setLoadError(null)
    commentAdminList({
      page,
      size: pageSize,
      keyword: searchQuery.trim() || undefined,
      status: statusFilter,
    })
      .then((res) => {
        setComments(res?.list || [])
        setTotal(res?.total || 0)
      })
      .catch((err) => {
        console.error('Failed to refresh comments:', err)
        setLoadError('Failed to refresh comments. Please try again.')
        toast.error('Failed to refresh comments.')
      })
      .finally(() => {
        setLoading(false)
      })
  }

  // Pull-to-refresh handler for mobile touch gesture
  const handlePullRefresh = async () => {
    try {
      const res = await commentAdminList({
        page,
        size: pageSize,
        keyword: searchQuery.trim() || undefined,
        status: statusFilter,
      })
      setComments(res?.list || [])
      setTotal(res?.total || 0)
    } catch (err) {
      console.error('Failed to refresh comments:', err)
      toast.error('Failed to refresh comments.')
    }
  }

  // Handle Search submit
  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault()
    setPage(1)
    setSearchQuery(keyword)
  }

  // Handle delete comment
  const handleDeleteComment = async (commentId: string) => {
    if (!isAdmin || deletingCommentId) return
    setConfirmAction({ type: 'comment', commentId })
  }

  const executeDeleteComment = async (commentId: string) => {
    if (!isAdmin || deletingCommentId) return
    setDeletingCommentId(commentId)
    try {
      await commentDelete({ commentId })
      setComments((prev) => prev.filter((item) => item.commentId !== commentId))
      setTotal((prev) => Math.max(0, prev - 1))
      toast.success('Comment deleted successfully')
    } catch {
      // Handled by request wrapper
    } finally {
      setDeletingCommentId(null)
    }
  }

  // Open reply box for a specific comment
  const handleOpenReplyBox = (item: CommentAdminVo) => {
    setReplyingCommentId(item.commentId)
    setReplyText(item.replyContent || '')
  }

  // Cancel replying
  const handleCancelReply = () => {
    setReplyingCommentId(null)
    setReplyText('')
  }

  // Submit Admin Reply
  const handleSubmitReply = async (commentId: string) => {
    const trimmed = replyText.trim()
    if (!trimmed) {
      toast.error('Reply content cannot be empty')
      return
    }

    setSubmittingReply(true)
    try {
      const updated = await commentReply({
        commentId,
        replyContent: trimmed,
      })

      setComments((prev) =>
        prev.map((item) =>
          item.commentId === commentId
            ? { ...item, replyContent: updated.replyContent, replyTime: updated.replyTime }
            : item
        )
      )
      toast.success('Reply posted successfully')
      setReplyingCommentId(null)
      setReplyText('')
    } catch {
      // Handled by request wrapper
    } finally {
      setSubmittingReply(false)
    }
  }

  // Delete Admin Reply
  const handleDeleteReply = async (commentId: string) => {
    setConfirmAction({ type: 'reply', commentId })
  }

  const executeDeleteReply = async (commentId: string) => {
    try {
      await commentDeleteReply({ commentId })
      setComments((prev) =>
        prev.map((item) =>
          item.commentId === commentId
            ? { ...item, replyContent: null, replyTime: null }
            : item
        )
      )
      toast.success('Reply removed')
    } catch {
      // Handled by request wrapper
    }
  }

  // Open photo in viewer modal
  const handlePreviewPhoto = async (item: CommentAdminVo) => {
    const previewUrl = item.photoPreview || item.photoThumbnail || ''
    const thumbUrl = item.photoThumbnail || item.photoPreview || ''
    const initialPhoto: PhotoVo = {
      photoId: item.photoId,
      name: item.photoName || 'Photo',
      thumbHash: item.thumbHash ?? null,
      checksum: null,
      type: 'image/jpeg',
      typeDesc: item.typeDesc || 'jpg',
      size: 0,
      width: 1920,
      height: 1080,
      takenTime: item.createTime,
      createTime: item.createTime,
      recycleTime: null,
      userId: '',
      status: 0,
      storageId: null,
      allowDownload: 1,
      visibility: 1,
      rotation: 0,
      key: previewUrl,
      preview: previewUrl,
      thumbnail: thumbUrl,
      exif: null,
      latitude: null,
      longitude: null,
      altitude: null,
      storageName: null,
      storageTypeDesc: null,
    }
    setViewerPhotos([initialPhoto])
    setViewerIndex(0)
    setViewerOpen(true)

    // Fetch full PhotoVo from backend with original resolution and EXIF data
    try {
      const res = await photoList({ photoIds: [item.photoId], size: 1 })
      if (res?.list && res.list.length > 0) {
        setViewerPhotos(res.list)
      }
    } catch {
      // Keep initialPhoto
    }
  }

  const totalPages = Math.ceil(total / pageSize)
  const isPageLoading = loading || (!isInitialized && isAdmin)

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
          <main id="main-content" className="flex h-screen flex-col items-center justify-center p-6 text-center">
            <ShieldAlert className="size-12 text-destructive mb-3" />
            <h2 className="text-xl font-bold">Access Restricted</h2>
            <p className="text-sm text-muted-foreground mt-1 mb-4">
              You must be logged in as an Administrator to manage comments.
            </p>
            <Button onClick={() => router.push('/photos')} className="min-h-10 sm:min-h-9">Go to Gallery</Button>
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
          {/* Top Bar Header */}
          <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center justify-between gap-2 border-b bg-background/95 px-4 transition-[width,height] ease-linear">
            <div className="flex min-w-0 items-center gap-2">
              <SidebarTrigger className="-ml-1" />
              <Separator orientation="vertical" className="mr-2 data-vertical:h-4" />
              <Breadcrumb>
                <BreadcrumbList>
                  <BreadcrumbItem>
                    <BreadcrumbPage className="flex items-center gap-1.5 font-semibold">
                      <MessageSquare className="size-4 text-primary" />
                      <span>Comments Management</span>
                    </BreadcrumbPage>
                  </BreadcrumbItem>
                </BreadcrumbList>
              </Breadcrumb>
            </div>

            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5 text-xs h-10 sm:h-8"
                onClick={handleRefresh}
                disabled={loading}
              >
                <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">Refresh</span>
              </Button>
            </div>
          </header>

          {/* Main Dashboard Content with Universal Pull-to-Refresh */}
          <PullToRefresh
            onRefresh={handlePullRefresh}
            disabled={viewerOpen || replyingCommentId !== null}
          >
            <main id="main-content" className="flex-1 space-y-4 p-4 md:p-6 pb-24 md:pb-8 max-w-7xl mx-auto w-full">
            {/* Filter & Search Bar */}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 bg-muted/40 p-3 rounded-xl border">
              {/* Status Filter Tabs */}
              <div className="flex flex-wrap items-center p-1 rounded-lg bg-background border text-xs font-medium">
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter('all')
                    setPage(1)
                  }}
                  className={`px-3 min-h-10 sm:min-h-8 rounded-md transition-colors cursor-pointer ${
                    statusFilter === 'all'
                      ? 'bg-primary text-primary-foreground font-semibold shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  All ({total})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter('unreplied')
                    setPage(1)
                  }}
                  className={`px-3 min-h-10 sm:min-h-8 rounded-md transition-colors cursor-pointer ${
                    statusFilter === 'unreplied'
                      ? 'bg-primary text-primary-foreground font-semibold shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  Unreplied
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter('replied')
                    setPage(1)
                  }}
                  className={`px-3 min-h-10 sm:min-h-8 rounded-md transition-colors cursor-pointer ${
                    statusFilter === 'replied'
                      ? 'bg-primary text-primary-foreground font-semibold shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  Replied
                </button>
              </div>

              {/* Search Form */}
              <form onSubmit={handleSearch} className="flex items-center gap-2 flex-1 sm:max-w-xs">
                <div className="relative w-full">
                  <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
                  <input
                    type="text"
                    aria-label="Search comments"
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                    placeholder="Search comment, name, media"
                    className="w-full h-10 sm:h-8 pl-8 pr-8 text-xs rounded-lg border bg-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                  {keyword && (
                    <button
                      type="button"
                      aria-label="Clear comment search"
                      onClick={() => {
                        setKeyword('')
                        setSearchQuery('')
                        setPage(1)
                      }}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 size-7 flex items-center justify-center text-muted-foreground hover:text-foreground"
                    >
                      <X className="size-3.5" />
                    </button>
                  )}
                </div>
                <Button type="submit" size="sm" variant="secondary" className="h-10 sm:h-8 text-xs px-3">
                  Search
                </Button>
              </form>
            </div>

            {/* Comments List */}
            {isPageLoading ? (
              <div className="flex flex-col items-center justify-center py-20 gap-3 text-muted-foreground">
                <Loader2 className="size-8 animate-spin text-primary" />
                <span className="text-sm font-medium">
                  Loading comments...
                </span>
              </div>
            ) : loadError ? (
              <div className="flex flex-col items-center justify-center py-20 text-center border border-destructive/30 rounded-2xl bg-destructive/5 p-6 gap-3">
                <AlertTriangle className="size-8 text-destructive" />
                <p className="text-sm font-medium text-destructive">{loadError}</p>
                <Button type="button" variant="outline" size="sm" onClick={handleRefresh} className="h-10 sm:h-8 gap-1.5 text-xs">
                  <RefreshCw className="size-3.5" />
                  <span>Try Again</span>
                </Button>
              </div>
            ) : comments.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-24 text-center border rounded-2xl bg-muted/20 p-6">
                <div className="size-16 rounded-full bg-primary/10 flex items-center justify-center text-primary mb-3">
                  <MessageSquare className="size-8 stroke-1" />
                </div>
                <h3 className="text-base font-semibold">
                  {searchQuery || statusFilter !== 'all'
                    ? 'No comments found'
                    : 'No comments yet'}
                </h3>
                <p className="text-xs text-muted-foreground mt-1 max-w-sm">
                  {searchQuery || statusFilter !== 'all'
                    ? 'Try clearing your search keyword or changing status filters.'
                    : 'When visitors leave comments on photos or videos, they will appear here.'}
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {comments.map((item) => (
                  <div
                    key={item.commentId}
                    className="flex flex-col sm:flex-row items-start gap-4 p-4 rounded-xl border bg-card hover:bg-muted/10 transition-colors shadow-xs"
                  >
                    {/* Photo Thumbnail */}
                    <button
                      type="button"
                      onClick={() => handlePreviewPhoto(item)}
                      aria-label={`View media ${item.photoName || ''}`}
                      className="group relative size-20 sm:size-24 rounded-lg overflow-hidden shrink-0 bg-neutral-950 border border-border/60 cursor-pointer flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      title="Click to view media"
                    >
                      <MediaThumbnail
                        src={item.photoThumbnail}
                        previewSrc={item.photoPreview}
                        thumbHash={item.thumbHash}
                        alt={item.photoName || ''}
                        showVideoBadge={false}
                        className="size-full"
                        imgClassName="group-hover:scale-105 transition-transform duration-300"
                      />
                      <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity flex items-center justify-center text-white z-10">
                        <ExternalLink className="size-4" />
                      </div>
                    </button>

                    {/* Main Content Area */}
                    <div className="flex-1 min-w-0 space-y-2 w-full">
                      {/* Top Header: Commenter & Photo Info */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <div className="size-7 rounded-full bg-primary/10 text-primary font-semibold flex items-center justify-center text-xs">
                            {item.name.charAt(0).toUpperCase()}
                          </div>
                          <div>
                            <span className="font-semibold text-sm text-foreground">
                              {item.name}
                            </span>
                            <span className="text-xs text-muted-foreground ml-2">
                              {formatRelativeTime(item.createTime, locale)}
                            </span>
                          </div>
                        </div>

                        {/* Photo Name pill */}
                        {item.photoName && (
                          <button
                            type="button"
                            onClick={() => handlePreviewPhoto(item)}
                            className="text-[11px] font-medium text-muted-foreground hover:text-primary transition-colors truncate max-w-[200px] border px-2 py-1 rounded-md bg-muted/40 cursor-pointer"
                          >
                            {item.photoName}
                          </button>
                        )}
                      </div>

                      {/* Comment Body */}
                      <p className="text-xs text-foreground/90 leading-relaxed whitespace-pre-wrap break-words bg-muted/30 p-2.5 rounded-lg border">
                        {item.content}
                      </p>

                      {/* Admin Reply Display or Form */}
                      {item.replyContent && replyingCommentId !== item.commentId && (
                        <div className="relative mt-2 ml-2 pl-3 border-l-2 border-primary/40 bg-primary/5 p-2.5 rounded-r-lg space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 text-xs font-semibold text-primary">
                              <ShieldCheck className="size-3.5" />
                              <span>Reply by Admin</span>
                              {item.replyTime && (
                                <span className="text-[10px] font-normal text-muted-foreground ml-1">
                                  ({formatRelativeTime(item.replyTime, locale)})
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1">
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label="Edit reply"
                                className="size-9 sm:size-7 text-muted-foreground hover:text-primary rounded"
                                onClick={() => handleOpenReplyBox(item)}
                                title="Edit reply"
                              >
                                <Pencil className="size-3.5" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label="Delete reply"
                                className="size-9 sm:size-7 text-muted-foreground hover:text-destructive rounded"
                                onClick={() => handleDeleteReply(item.commentId)}
                                title="Delete reply"
                              >
                                <Trash2 className="size-3.5" />
                              </Button>
                            </div>
                          </div>
                          <p className="text-xs text-foreground/90 whitespace-pre-wrap break-words">
                            {item.replyContent}
                          </p>
                        </div>
                      )}

                      {/* Inline Reply Box when replying */}
                      {replyingCommentId === item.commentId && (
                        <div className="mt-2 ml-2 pl-3 border-l-2 border-primary bg-muted/40 p-3 rounded-r-lg space-y-2">
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-primary">
                            <MessageSquareReply className="size-3.5" />
                            <span>
                              {item.replyContent
                                ? 'Edit Admin Reply'
                                : 'Reply to Comment'}
                            </span>
                          </div>
                          <textarea
                            aria-label="Admin reply text"
                            value={replyText}
                            onChange={(e) => setReplyText(e.target.value)}
                            placeholder="Write your admin reply"
                            maxLength={500}
                            rows={2}
                            disabled={submittingReply}
                            className="w-full text-xs p-2 rounded-md border bg-background resize-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          />
                          <div className="flex items-center justify-end gap-2">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 text-xs px-2.5"
                              disabled={submittingReply}
                              onClick={handleCancelReply}
                            >
                              Cancel
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              className="h-7 text-xs px-3 gap-1"
                              disabled={submittingReply || !replyText.trim()}
                              onClick={() => handleSubmitReply(item.commentId)}
                            >
                              {submittingReply ? (
                                <Loader2 className="size-3 animate-spin" />
                              ) : (
                                <CornerDownRight className="size-3" />
                              )}
                              <span>Post Reply</span>
                            </Button>
                          </div>
                        </div>
                      )}

                      {/* Action Bar */}
                      {replyingCommentId !== item.commentId && (
                        <div className="flex items-center justify-between pt-1 border-t border-muted/60">
                          <div>
                            {!item.replyContent && (
                              <Button
                                variant="outline"
                                size="sm"
                                className="h-7 text-xs gap-1 text-primary hover:text-primary hover:bg-primary/10 border-primary/20"
                                onClick={() => handleOpenReplyBox(item)}
                              >
                                <MessageSquareReply className="size-3" />
                                <span>Reply</span>
                              </Button>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5">
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 text-xs text-destructive hover:text-destructive hover:bg-destructive/10 gap-1"
                              disabled={deletingCommentId === item.commentId}
                              onClick={() => handleDeleteComment(item.commentId)}
                            >
                              {deletingCommentId === item.commentId ? (
                                <Loader2 className="size-3 animate-spin" />
                              ) : (
                                <Trash2 className="size-3" />
                              )}
                              <span>Delete</span>
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Pagination Controls */}
            {!loading && totalPages > 1 && (
              <div className="flex items-center justify-between border-t pt-4 text-xs text-muted-foreground">
                <span>
                  {`Page ${page} of ${totalPages} (${total} total)`}
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 px-2.5 text-xs"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    <ChevronLeft className="size-3.5 mr-1" />
                    <span>Previous</span>
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 px-2.5 text-xs"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  >
                    <span>Next</span>
                    <ChevronRight className="size-3.5 ml-1" />
                  </Button>
                </div>
              </div>
            )}
          </main>
        </PullToRefresh>
        </SidebarInset>
      </SidebarProvider>

      {/* Photo Viewer Modal for Previews */}
      <PhotoViewer
        open={viewerOpen}
        photos={viewerPhotos}
        index={viewerIndex}
        onBack={() => setViewerOpen(false)}
        onBrowserBack={() => setViewerOpen(false)}
      />

      <AlertDialogDestructive
        open={confirmAction !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmAction(null)
        }}
        title={confirmAction?.type === 'reply' ? 'Remove Admin Reply?' : 'Delete Comment?'}
        description={
          confirmAction?.type === 'reply'
            ? 'This will remove your published admin reply from this comment.'
            : 'This will permanently delete this visitor comment.'
        }
        confirmText={confirmAction?.type === 'reply' ? 'Remove Reply' : 'Delete Comment'}
        onConfirm={() => {
          const pending = confirmAction
          setConfirmAction(null)
          if (!pending) return
          if (pending.type === 'comment') {
            void executeDeleteComment(pending.commentId)
          } else {
            void executeDeleteReply(pending.commentId)
          }
        }}
      />
    </>
  )
}
