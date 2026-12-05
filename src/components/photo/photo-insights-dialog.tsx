"use client"

import { useCallback, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { type PhotoInsightsDetailVo } from "@/server/entity/vo/insights"
import { getPhotoInsightsDetail, resetPhotoReactions } from "@/request/insights"
import { MediaThumbnail } from "@/components/common/media-thumbnail"
import { Eye, Download, Heart, MessageSquare, RotateCcw, Share2, TrendingUp, Loader2, Calendar } from "lucide-react"
import { toast } from "sonner"
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
} from "recharts"
import { useModalBackHandler } from "@/hooks/use-modal-back-handler"

// This component renders an individual photo analytics and insights modal for Admin.

interface PhotoInsightsDialogProps {
  photoId: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onReactionReset?: () => void
}

export function PhotoInsightsDialog({ photoId, open, onOpenChange, onReactionReset }: PhotoInsightsDialogProps) {
  // Intercept Android / mobile back gesture to close modal cleanly
  useModalBackHandler(open, onOpenChange)

  // detail stores the fetched photo analytics details
  const [detail, setDetail] = useState<PhotoInsightsDetailVo | null>(null)
  // loading indicates active API request
  const [loading, setLoading] = useState(false)
  // error stores any fetch failure message
  const [error, setError] = useState<string | null>(null)
  // resettingReactions indicates in-progress reset API call
  const [resettingReactions, setResettingReactions] = useState(false)
  const [confirmingReset, setConfirmingReset] = useState(false)

  const handleResetReactions = async () => {
    if (!photoId) return
    setResettingReactions(true)
    try {
      await resetPhotoReactions(photoId)
      toast.success("Reactions have been reset for this media.")
      setConfirmingReset(false)
      onReactionReset?.()
      // Refresh photo insights
      const updated = await getPhotoInsightsDetail(photoId)
      if (updated) setDetail(updated)
    } catch (err) {
      console.error("Failed to reset reactions:", err)
      toast.error("Failed to reset reactions.")
    } finally {
      setResettingReactions(false)
    }
  }

  const loadInsights = useCallback(() => {
    if (!photoId) return
    setLoading(true)
    setError(null)
    getPhotoInsightsDetail(photoId)
      .then((res) => {
        if (res) {
          setDetail(res)
        } else {
          setError("Photo analytics not available.")
        }
      })
      .catch((err) => {
        console.error("Failed to load photo insights:", err)
        setError("Unable to load insights for this photo.")
      })
      .finally(() => {
        setLoading(false)
      })
  }, [photoId])

  useEffect(() => {
    if (!open || !photoId) {
      setDetail(null)
      setError(null)
      setConfirmingReset(false)
      return
    }

    loadInsights()
  }, [open, photoId, loadInsights])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl max-h-[90dvh] overflow-y-auto p-6 rounded-2xl border-border bg-background">
        <DialogHeader className="pb-3 border-b border-border/60">
          <DialogTitle className="text-base font-bold flex items-center gap-2">
            <TrendingUp className="size-4 text-primary" aria-hidden="true" />
            <span>Media Insights & Analytics</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            Detailed public engagement performance for this item
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="py-20 flex flex-col items-center justify-center gap-2 text-muted-foreground">
            <Loader2 className="size-6 animate-spin text-primary" aria-hidden="true" />
            <span className="text-xs">Loading analytics...</span>
          </div>
        ) : error ? (
          <div className="py-12 flex flex-col items-center justify-center gap-3 text-center">
            <p className="text-sm text-destructive font-medium">{error}</p>
            <Button type="button" variant="outline" size="sm" onClick={loadInsights}>
              Retry
            </Button>
          </div>
        ) : !detail ? (
          <div className="py-12 text-center text-xs text-muted-foreground">
            No data available for this item yet.
          </div>
        ) : (
          <div className="space-y-6 pt-2">
            {/* Photo Header Card */}
            <div className="flex items-center gap-4 p-3 rounded-xl bg-card border border-border/70">
              <MediaThumbnail
                src={detail.thumbnail}
                alt={detail.name}
                type={detail.type}
                videoSrc={detail.key}
                showVideoBadge="label"
                className="size-16 rounded-lg border border-border/60"
              />
              <div className="min-w-0 flex-1">
                <h4 className="font-semibold text-sm truncate text-foreground">{detail.name}</h4>
                <div className="flex flex-wrap items-center gap-2 mt-1.5 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1 font-medium text-foreground">
                    <Eye className="size-3.5 text-primary" />
                    {detail.totalViews.toLocaleString()} views
                  </span>
                  <span>•</span>
                  <span className="inline-flex items-center gap-1">
                    <Download className="size-3 text-amber-500" />
                    {detail.downloads} downloads
                  </span>
                  <span>•</span>
                  <span className="inline-flex items-center gap-1">
                    <MessageSquare className="size-3 text-blue-500" />
                    {detail.comments}
                  </span>
                  <span>•</span>
                  <span className="inline-flex items-center gap-1">
                    <Share2 className="size-3 text-emerald-500" />
                    {detail.shares}
                  </span>
                </div>
              </div>
            </div>

            {/* View Velocity Breakdown */}
            <div>
              <div className="text-xs font-semibold text-muted-foreground mb-2.5 flex items-center gap-1.5">
                <Calendar className="size-3.5" aria-hidden="true" />
                <span>Public View Velocity</span>
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                <div className="p-3 rounded-xl bg-card border border-border/70 text-center">
                  <div className="text-xs text-muted-foreground font-medium">Today</div>
                  <div className="text-lg font-bold mt-0.5 text-foreground tabular-nums">
                    {detail.viewsToday.toLocaleString()}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-card border border-border/70 text-center">
                  <div className="text-xs text-muted-foreground font-medium">This Week</div>
                  <div className="text-lg font-bold mt-0.5 text-foreground tabular-nums">
                    {detail.viewsThisWeek.toLocaleString()}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-card border border-border/70 text-center">
                  <div className="text-xs text-muted-foreground font-medium">This Month</div>
                  <div className="text-lg font-bold mt-0.5 text-foreground tabular-nums">
                    {detail.viewsThisMonth.toLocaleString()}
                  </div>
                </div>
              </div>
            </div>

            {/* Interaction Badges */}
            <div className="grid grid-cols-3 gap-2.5">
              <div className="flex items-center gap-2.5 p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-800 dark:text-amber-300">
                <Download className="size-4 shrink-0" aria-hidden="true" />
                <div className="min-w-0 text-left">
                  <div className="text-[10px] font-medium leading-none opacity-85">Downloads</div>
                  <div className="text-base font-bold leading-tight mt-0.5 tabular-nums">{detail.downloads}</div>
                </div>
              </div>
              <div className="flex items-center gap-2.5 p-2.5 rounded-xl bg-blue-500/10 border border-blue-500/20 text-blue-800 dark:text-blue-300">
                <MessageSquare className="size-4 shrink-0" aria-hidden="true" />
                <div className="min-w-0 text-left">
                  <div className="text-[10px] font-medium leading-none opacity-85">Comments</div>
                  <div className="text-base font-bold leading-tight mt-0.5 tabular-nums">{detail.comments}</div>
                </div>
              </div>
              <div className="flex items-center gap-2.5 p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-800 dark:text-emerald-300">
                <Share2 className="size-4 shrink-0" aria-hidden="true" />
                <div className="min-w-0 text-left">
                  <div className="text-[10px] font-medium leading-none opacity-85">Shares</div>
                  <div className="text-base font-bold leading-tight mt-0.5 tabular-nums">{detail.shares}</div>
                </div>
              </div>
            </div>

            {/* Visitor Reactions Breakdown */}
            <div className="p-3.5 rounded-xl bg-card border border-border/70 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <Heart className="size-3.5 text-rose-600 dark:text-rose-400 fill-rose-500/20" aria-hidden="true" />
                  <span>Visitor Reactions</span>
                  <span className="ml-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/15 text-rose-800 dark:text-rose-300 tabular-nums">
                    {detail.reactions?.total || 0} total
                  </span>
                </div>
                {detail.reactions && detail.reactions.total > 0 && (
                  confirmingReset ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleResetReactions}
                        disabled={resettingReactions}
                        className="min-h-8 px-2.5 rounded-lg bg-destructive text-destructive-foreground text-[11px] font-medium cursor-pointer disabled:opacity-50"
                      >
                        {resettingReactions ? "Resetting..." : "Confirm reset"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmingReset(false)}
                        disabled={resettingReactions}
                        className="min-h-8 px-2 rounded-lg border border-border text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmingReset(true)}
                      disabled={resettingReactions}
                      className="inline-flex items-center gap-1 min-h-8 px-2 text-[11px] text-destructive hover:underline cursor-pointer disabled:opacity-50"
                    >
                      <RotateCcw className="size-3" aria-hidden="true" />
                      <span>Reset Reactions</span>
                    </button>
                  )
                )}
              </div>

              {/* Reaction Breakdown */}
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="p-2 rounded-lg bg-muted/60 border border-border/50">
                  <div className="text-[11px] font-medium text-muted-foreground mt-0.5">Love</div>
                  <div className="text-xs font-bold text-foreground mt-0.5 tabular-nums">{detail.reactions?.love || 0}</div>
                </div>
                <div className="p-2 rounded-lg bg-muted/60 border border-border/50">
                  <div className="text-[11px] font-medium text-muted-foreground mt-0.5">Fire</div>
                  <div className="text-xs font-bold text-foreground mt-0.5 tabular-nums">{detail.reactions?.fire || 0}</div>
                </div>
                <div className="p-2 rounded-lg bg-muted/60 border border-border/50">
                  <div className="text-[11px] font-medium text-muted-foreground mt-0.5">Clap</div>
                  <div className="text-xs font-bold text-foreground mt-0.5 tabular-nums">{detail.reactions?.clap || 0}</div>
                </div>
              </div>
            </div>

            {/* 30-Day Views Trend Chart */}
            <div className="pt-2">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold text-muted-foreground">
                  30-Day View Trend
                </span>
                <span className="text-[11px] text-muted-foreground">Daily public views</span>
              </div>
              <div className="h-44 w-full rounded-xl bg-card border border-border/70 p-3 pt-4">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={detail.chart.points} margin={{ top: 5, right: 5, left: -25, bottom: 0 }}>
                    <defs>
                      <linearGradient id="photoViewGradient" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="var(--color-primary, #d97706)" stopOpacity={0.35} />
                        <stop offset="95%" stopColor="var(--color-primary, #d97706)" stopOpacity={0.0} />
                      </linearGradient>
                    </defs>
                    <XAxis
                      dataKey="label"
                      tick={{ fontSize: 10, fill: "currentColor", opacity: 0.65 }}
                      axisLine={false}
                      tickLine={false}
                      interval="preserveStartEnd"
                    />
                    <YAxis
                      allowDecimals={false}
                      tick={{ fontSize: 10, fill: "currentColor", opacity: 0.65 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip
                      content={({ active, payload }) => {
                        if (active && payload && payload.length) {
                          const data = payload[0].payload
                          return (
                            <div className="rounded-lg bg-popover border border-border px-2.5 py-1.5 shadow-md text-xs">
                              <p className="font-semibold text-foreground">{data.date}</p>
                              <p className="text-primary font-medium">{data.views} public views</p>
                            </div>
                          )
                        }
                        return null
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="views"
                      stroke="var(--color-primary, #d97706)"
                      strokeWidth={2}
                      fillOpacity={1}
                      fill="url(#photoViewGradient)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
