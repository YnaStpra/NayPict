"use client"

import { useEffect, useState, useMemo } from "react"
import Image from "next/image"
import dynamic from "next/dynamic"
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
import { AppSidebar } from "@/components/layout/app-sidebar"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { useApp } from "@/app/provider"
import { useRequireAdmin } from "@/hooks/use-require-admin"
import { AlertDialogDestructive } from "@/components/common/alert-destructive"
import {
  type InsightsChartDataVo,
  type InsightsOverviewVo,
  type InsightsTopPhotoVo,
  type InsightsTopReactionPhotoVo,
} from "@/server/entity/vo/insights"
import { type PhotoVo } from "@/server/entity/vo/photo"
import { toast } from "sonner"
import {
  getInsightsChart,
  getInsightsOverview,
  getInsightsTopPhotos,
  resetInsights,
  resetPhotoReactions,
  resetAllReactions,
} from "@/request/insights"
import { useLocale } from "next-intl"
import { photoList } from "@/request/photo"
import { formatRelativeTime } from "@/lib/date"
import { MediaThumbnail } from "@/components/common/media-thumbnail"
import {
  BarChart3,
  Calendar,
  Clock,
  Download,
  Eye,
  Heart,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  TrendingUp,
  Trash2,
} from "lucide-react"
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from "recharts"
import { PhotoInsightsDialog } from "@/components/photo/photo-insights-dialog"
import { OdometerCounter } from "@/components/ui/odometer-counter"

// Dynamically import PhotoViewer for smooth previewing
const PhotoViewer = dynamic(
  () => import("@/components/photo/photo-viewer").then((mod) => mod.PhotoViewer),
  { ssr: false }
)

export default function AdminInsightsPage() {
  const locale = useLocale()
  const { sidebarOpen, setSidebarOpen } = useApp()
  const { isAdmin, checkingAuth } = useRequireAdmin()

  // Insights statistics states
  const [overview, setOverview] = useState<InsightsOverviewVo | null>(null)
  const [chartData, setChartData] = useState<InsightsChartDataVo | null>(null)
  const [chartRange, setChartRange] = useState<"7d" | "30d" | "90d">("7d")
  const [topPhotos, setTopPhotos] = useState<{
    mostViewed: InsightsTopPhotoVo[]
    mostCommented: InsightsTopPhotoVo[]
    mostReacted: InsightsTopReactionPhotoVo[]
  }>({ mostViewed: [], mostCommented: [], mostReacted: [] })

  const [loading, setLoading] = useState(true)
  const [chartLoading, setChartLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmModal, setConfirmModal] = useState<
    | { type: "insights" }
    | { type: "allReactions" }
    | { type: "photoReactions"; photoId: string; photoName: string }
    | null
  >(null)

  // Single-photo insights dialog state
  const [selectedPhotoIdForInsights, setSelectedPhotoIdForInsights] = useState<string | null>(null)
  const [insightsDialogOpen, setInsightsDialogOpen] = useState(false)

  // Photo viewer modal state for previewing ranked photos
  const [viewerOpen, setViewerOpen] = useState(false)
  const [viewerPhotos, setViewerPhotos] = useState<PhotoVo[]>([])
  const [viewerIndex, setViewerIndex] = useState(0)

  // 2. Fetch all overview data once authenticated
  const loadAllData = () => {
    setLoading(true)
    setError(null)
    Promise.all([
      getInsightsOverview(),
      getInsightsChart(chartRange),
      getInsightsTopPhotos(1000),
    ])
      .then(([overviewRes, chartRes, topPhotosRes]) => {
        setOverview(overviewRes)
        setChartData(chartRes)
        setTopPhotos(topPhotosRes || { mostViewed: [], mostCommented: [], mostReacted: [] })
      })
      .catch((err) => {
        console.error("Failed to load insights:", err)
        setError("Unable to load insights. Please check your database connection.")
      })
      .finally(() => {
        setLoading(false)
      })
  }

  // Sort mode for public viewed media: 'views' (highest views) or 'recent' (latest view activity)
  const [viewedSort, setViewedSort] = useState<"views" | "recent">("views")

  // Filtered and sorted public viewed media (strictly views > 0, sorted by selected mode)
  const sortedViewedPhotos = useMemo(() => {
    const list = (topPhotos.mostViewed || []).filter((p) => p.viewCount > 0)
    return [...list].sort((a, b) => {
      if (viewedSort === "recent") {
        const timeA = a.lastViewedAt ? new Date(a.lastViewedAt).getTime() : 0
        const timeB = b.lastViewedAt ? new Date(b.lastViewedAt).getTime() : 0
        if (timeB !== timeA) return timeB - timeA
        return b.viewCount - a.viewCount
      }
      if (b.viewCount !== a.viewCount) return b.viewCount - a.viewCount
      const timeA = a.lastViewedAt ? new Date(a.lastViewedAt).getTime() : 0
      const timeB = b.lastViewedAt ? new Date(b.lastViewedAt).getTime() : 0
      return timeB - timeA
    })
  }, [topPhotos.mostViewed, viewedSort])

  const [resetting, setResetting] = useState(false)

  // Reset all insights statistics and interaction records
  const handleResetInsights = () => {
    setConfirmModal({ type: "insights" })
  }

  const executeResetInsights = async () => {
    setResetting(true)
    try {
      await resetInsights()
      toast.success("Insights statistics have been reset successfully.")
      loadAllData()
    } catch (err: any) {
      console.error("Failed to reset insights:", err)
      if (!err?.__toastShown) {
        toast.error("Failed to reset insights. Please try again.")
      }
    } finally {
      setResetting(false)
    }
  }

  // Reset reactions for a specific photo
  const handleResetPhotoReactions = (photoId: string, photoName: string, e: React.MouseEvent) => {
    e.stopPropagation()
    setConfirmModal({ type: "photoReactions", photoId, photoName })
  }

  const executeResetPhotoReactions = async (photoId: string, photoName: string) => {
    try {
      await resetPhotoReactions(photoId)
      toast.success(`Reactions for "${photoName}" have been reset.`)
      loadAllData()
    } catch (err: any) {
      console.error("Failed to reset photo reactions:", err)
      if (!err?.__toastShown) {
        toast.error("Failed to reset reactions for this item.")
      }
    }
  }

  // Reset all reactions across the gallery
  const handleResetAllReactions = () => {
    setConfirmModal({ type: "allReactions" })
  }

  const executeResetAllReactions = async () => {
    try {
      await resetAllReactions()
      toast.success("All gallery reactions have been reset successfully.")
      loadAllData()
    } catch (err: any) {
      console.error("Failed to reset all gallery reactions:", err)
      if (!err?.__toastShown) {
        toast.error("Failed to reset all gallery reactions.")
      }
    }
  }

  useEffect(() => {
    if (isAdmin) {
      Promise.all([
        getInsightsOverview(),
        getInsightsChart(chartRange),
        getInsightsTopPhotos(1000),
      ])
        .then(([overviewRes, chartRes, topPhotosRes]) => {
          setOverview(overviewRes)
          setChartData(chartRes)
          setTopPhotos(topPhotosRes || { mostViewed: [], mostCommented: [], mostReacted: [] })
        })
        .catch((err) => {
          console.error("Failed to load insights:", err)
          setError("Unable to load insights. Please check your database connection.")
        })
        .finally(() => {
          setLoading(false)
        })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin])

  // 3. Handle Chart Range Switch (7d / 30d / 90d)
  const handleRangeChange = async (range: "7d" | "30d" | "90d") => {
    setChartRange(range)
    setChartLoading(true)
    try {
      const res = await getInsightsChart(range)
      setChartData(res)
    } catch (err) {
      console.error("Failed to update chart range:", err)
    } finally {
      setChartLoading(false)
    }
  }

  // 4. Open photo in Lightbox Viewer
  const handleOpenPhotoViewer = async (photoId: string) => {
    try {
      const res = await photoList({ photoIds: [photoId], size: 1 })
      if (res?.list && res.list.length > 0) {
        setViewerPhotos(res.list)
        setViewerIndex(0)
        setViewerOpen(true)
      }
    } catch (err) {
      console.error("Failed to load photo details:", err)
    }
  }

  // 5. Open single-photo insights modal
  const handleOpenSingleInsights = (photoId: string, e: React.MouseEvent) => {
    e.stopPropagation()
    setSelectedPhotoIdForInsights(photoId)
    setInsightsDialogOpen(true)
  }

  if (checkingAuth) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-background">
        <Loader2 className="size-8 animate-spin text-primary" />
      </div>
    )
  }

  if (!isAdmin) {
    return null
  }

  return (
    <SidebarProvider open={sidebarOpen} onOpenChange={setSidebarOpen}>
      <AppSidebar />
      <SidebarInset>
        {/* Header */}
        <header className="sticky top-0 z-30 flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-2 bg-background/95 px-4 py-1.5 border-b">
          <div className="flex items-center gap-2">
            <SidebarTrigger className="-ml-1" />
            <Separator orientation="vertical" className="h-4" />
            <Breadcrumb>
              <BreadcrumbList>
                <BreadcrumbItem>
                  <BreadcrumbPage className="font-semibold flex items-center gap-2">
                    <BarChart3 className="size-4 text-primary" />
                    <span>Media Insights</span>
                  </BreadcrumbPage>
                </BreadcrumbItem>
              </BreadcrumbList>
            </Breadcrumb>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5 text-xs h-10 sm:h-8 text-destructive hover:bg-destructive/10 hover:text-destructive border-destructive/30 cursor-pointer"
              onClick={handleResetInsights}
              disabled={loading || resetting}
            >
              {resetting ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Trash2 className="size-3.5" />
              )}
              <span className="hidden sm:inline">Reset Statistics</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5 text-xs h-10 sm:h-8 cursor-pointer"
              onClick={loadAllData}
              disabled={loading || resetting}
            >
              <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
              <span className="hidden sm:inline">Refresh</span>
            </Button>
          </div>
        </header>

        {/* Main Dashboard Container */}
        <main id="main-content" className="p-4 md:p-8 pb-24 md:pb-8 space-y-6 max-w-7xl mx-auto w-full">
          {/* Header Section */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="text-xs font-medium text-muted-foreground">
                Admin analytics
              </div>
              <h1 className="text-2xl md:text-3xl font-medium tracking-tight text-foreground">
                Gallery Insights
              </h1>
              <p className="text-xs md:text-sm text-muted-foreground">
                Public visitor views, trends, and media interactions.
              </p>
            </div>
          </div>

          {error ? (
            <Card className="border-destructive/30 bg-destructive/5 text-destructive p-6 text-center">
              <p className="text-sm font-medium">{error}</p>
              <Button
                variant="outline"
                size="sm"
                className="mt-3 text-xs h-10 sm:h-8"
                onClick={loadAllData}
              >
                Try Again
              </Button>
            </Card>
          ) : loading && !overview ? (
            /* Skeleton Loading State */
            <div className="space-y-6">
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3.5 md:gap-4">
                {[1, 2, 3, 4, 5].map((i) => (
                  <div key={i} className="h-28 rounded-2xl bg-muted/60" />
                ))}
              </div>
              <div className="h-80 rounded-2xl bg-muted/60" />
              <div className="h-96 rounded-2xl bg-muted/60" />
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="h-96 rounded-2xl bg-muted/60" />
                <div className="h-96 rounded-2xl bg-muted/60" />
              </div>
            </div>
          ) : overview ? (
            <>
              {/* Top Overview Cards Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3.5 md:gap-4">
                {/* 1. Total Views Card */}
                <Card className="border-border/80 bg-card hover:border-foreground/20 transition-colors duration-150">
                  <CardHeader className="p-4 pb-2 flex flex-row items-center justify-between space-y-0">
                    <CardTitle className="text-xs font-medium text-muted-foreground">
                      Total views
                    </CardTitle>
                    <div className="p-2 rounded-lg bg-muted/70 text-muted-foreground">
                      <Eye className="size-4 stroke-[1.5]" />
                    </div>
                  </CardHeader>
                  <CardContent className="p-4 pt-1">
                    <div className="text-2xl md:text-3xl font-medium tracking-tight text-foreground tabular-nums">
                      <OdometerCounter target={overview.totalViews} />
                    </div>
                    <p className="text-xs text-muted-foreground mt-1">
                      Public visitor views
                    </p>
                  </CardContent>
                </Card>

                {/* 2. Total Media Card */}
                <Card className="border-border/80 bg-card hover:border-foreground/20 transition-colors duration-150">
                  <CardHeader className="p-4 pb-2 flex flex-row items-center justify-between space-y-0">
                    <CardTitle className="text-xs font-medium text-muted-foreground">
                      Total media
                    </CardTitle>
                    <div className="p-2 rounded-lg bg-muted/70 text-muted-foreground">
                      <ImageIcon className="size-4 stroke-[1.5]" />
                    </div>
                  </CardHeader>
                  <CardContent className="p-4 pt-1">
                    <div className="text-2xl md:text-3xl font-medium tracking-tight text-foreground tabular-nums">
                      <OdometerCounter target={overview.totalPhotos} />
                    </div>
                    <p className="text-xs text-muted-foreground mt-1">
                      Published in gallery
                    </p>
                  </CardContent>
                </Card>

                {/* 3. Total Downloads Card */}
                <Card className="border-border/80 bg-card hover:border-foreground/20 transition-colors duration-150">
                  <CardHeader className="p-4 pb-2 flex flex-row items-center justify-between space-y-0">
                    <CardTitle className="text-xs font-medium text-muted-foreground">
                      Downloads
                    </CardTitle>
                    <div className="p-2 rounded-lg bg-muted/70 text-muted-foreground">
                      <Download className="size-4 stroke-[1.5]" />
                    </div>
                  </CardHeader>
                  <CardContent className="p-4 pt-1">
                    <div className="text-2xl md:text-3xl font-medium tracking-tight text-foreground tabular-nums">
                      <OdometerCounter target={overview.totalDownloads} />
                    </div>
                    <p className="text-xs text-muted-foreground mt-1">
                      Original media downloads
                    </p>
                  </CardContent>
                </Card>

                {/* 4. Total Comments Card */}
                <Card className="border-border/80 bg-card hover:border-foreground/20 transition-colors duration-150">
                  <CardHeader className="p-4 pb-2 flex flex-row items-center justify-between space-y-0">
                    <CardTitle className="text-xs font-medium text-muted-foreground">
                      Comments
                    </CardTitle>
                    <div className="p-2 rounded-lg bg-muted/70 text-muted-foreground">
                      <MessageSquare className="size-4 stroke-[1.5]" />
                    </div>
                  </CardHeader>
                  <CardContent className="p-4 pt-1">
                    <div className="text-2xl md:text-3xl font-medium tracking-tight text-foreground tabular-nums">
                      <OdometerCounter target={overview.totalComments} />
                    </div>
                    <p className="text-xs text-muted-foreground mt-1">
                      Visitor responses
                    </p>
                  </CardContent>
                </Card>

                {/* 5. Total Reactions Card */}
                <Card className="border-border/80 bg-card hover:border-foreground/20 transition-colors duration-150 col-span-2 sm:col-span-1">
                  <CardHeader className="p-4 pb-2 flex flex-row items-center justify-between space-y-0">
                    <CardTitle className="text-xs font-medium text-muted-foreground">
                      Reactions
                    </CardTitle>
                    <div className="p-2 rounded-lg bg-muted/70 text-muted-foreground">
                      <Heart className="size-4 stroke-[1.5]" />
                    </div>
                  </CardHeader>
                  <CardContent className="p-4 pt-1">
                    <div className="text-2xl md:text-3xl font-medium tracking-tight text-foreground tabular-nums">
                      <OdometerCounter target={overview.totalReactions || 0} />
                    </div>
                    <div className="flex items-center gap-1.5 mt-1 text-xs text-muted-foreground flex-wrap tabular-nums">
                      <span>Love {overview.reactionsBreakdown?.love || 0}</span>
                      <span>•</span>
                      <span>Fire {overview.reactionsBreakdown?.fire || 0}</span>
                      <span>•</span>
                      <span>Likes {overview.reactionsBreakdown?.clap || 0}</span>
                    </div>
                  </CardContent>
                </Card>
              </div>

              {/* View Velocity Sub-Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 md:gap-4">
                <div className="flex items-center justify-between p-4 rounded-xl bg-card border border-border/70 shadow-xs">
                  <div>
                    <div className="text-xs font-medium text-muted-foreground">Views Today</div>
                    <div className="text-xl font-bold text-foreground mt-0.5">
                      {overview.viewsToday.toLocaleString()}
                    </div>
                  </div>
                  <div className="p-2 rounded-lg bg-muted text-foreground/80">
                    <Calendar className="size-4" />
                  </div>
                </div>

                <div className="flex items-center justify-between p-4 rounded-xl bg-card border border-border/70 shadow-xs">
                  <div>
                    <div className="text-xs font-medium text-muted-foreground">Views This Week</div>
                    <div className="text-xl font-bold text-foreground mt-0.5">
                      {overview.viewsThisWeek.toLocaleString()}
                    </div>
                  </div>
                  <div className="p-2 rounded-lg bg-muted text-foreground/80">
                    <TrendingUp className="size-4" />
                  </div>
                </div>

                <div className="flex items-center justify-between p-4 rounded-xl bg-card border border-border/70 shadow-xs">
                  <div>
                    <div className="text-xs font-medium text-muted-foreground">Views This Month</div>
                    <div className="text-xl font-bold text-foreground mt-0.5">
                      {overview.viewsThisMonth.toLocaleString()}
                    </div>
                  </div>
                  <div className="p-2 rounded-lg bg-muted text-foreground/80">
                    <BarChart3 className="size-4" />
                  </div>
                </div>
              </div>

              {/* Interactive Views Trend Chart Section */}
              <Card className="border-border/80 bg-card shadow-xs">
                <CardHeader className="p-5 pb-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <CardTitle className="text-base md:text-lg font-bold">
                      Public Gallery Views
                    </CardTitle>
                    <CardDescription className="text-xs">
                      Historical visitor traffic across public gallery
                    </CardDescription>
                  </div>

                  {/* Range Switcher Tabs */}
                  <div className="flex items-center p-1 rounded-xl bg-muted/70 border border-border/60 self-start sm:self-auto">
                    {(["7d", "30d", "90d"] as const).map((range) => (
                      <button
                        key={range}
                        type="button"
                        onClick={() => handleRangeChange(range)}
                        className={`px-3 py-1.5 min-h-9 sm:min-h-7 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                          chartRange === range
                            ? "bg-background text-foreground shadow-xs"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {range === "7d" ? "7 Days" : range === "30d" ? "30 Days" : "90 Days"}
                      </button>
                    ))}
                  </div>
                </CardHeader>

                <CardContent className="p-5 pt-4">
                  {chartLoading ? (
                    <div className="h-64 flex items-center justify-center text-muted-foreground">
                      <Loader2 className="size-6 animate-spin text-primary" />
                    </div>
                  ) : chartData && chartData.points.length > 0 ? (
                    <div className="h-64 md:h-72 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={chartData.points} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                          <defs>
                            <linearGradient id="mainViewGradient" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="5%" stopColor="var(--color-primary, #d97706)" stopOpacity={0.35} />
                              <stop offset="95%" stopColor="var(--color-primary, #d97706)" stopOpacity={0.0} />
                            </linearGradient>
                          </defs>
                          <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="currentColor" opacity={0.08} />
                          <XAxis
                            dataKey="label"
                            tick={{ fontSize: 11, fill: "currentColor", opacity: 0.6 }}
                            axisLine={false}
                            tickLine={false}
                            interval="preserveStartEnd"
                          />
                          <YAxis
                            allowDecimals={false}
                            tick={{ fontSize: 11, fill: "currentColor", opacity: 0.6 }}
                            axisLine={false}
                            tickLine={false}
                          />
                          <Tooltip
                            content={({ active, payload }) => {
                              if (active && payload && payload.length) {
                                const data = payload[0].payload
                                return (
                                  <div className="rounded-xl bg-popover border border-border px-3 py-2 shadow-lg text-xs">
                                    <p className="font-semibold text-foreground">{data.date}</p>
                                    <p className="text-primary font-bold mt-0.5">
                                      {data.views.toLocaleString()} public views
                                    </p>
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
                            strokeWidth={2.5}
                            fillOpacity={1}
                            fill="url(#mainViewGradient)"
                          />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>
                  ) : (
                    <div className="h-64 flex flex-col items-center justify-center text-muted-foreground gap-2">
                      <BarChart3 className="size-8 opacity-40" />
                      <p className="text-xs font-medium">No public views yet.</p>
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Photo Reactions & Community Engagement Card */}
              <Card className="border-border/80 bg-card shadow-xs">
                <CardHeader className="p-5 pb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <CardTitle className="text-base font-medium flex items-center gap-2">
                      <Heart className="size-4 stroke-[1.5] text-muted-foreground" />
                      <span>Media Reactions & Community Leaderboard</span>
                    </CardTitle>
                    <CardDescription className="text-xs">
                      Media that received public reactions (Love, Fire, Great Shot, Want to Visit, Likes)
                    </CardDescription>
                  </div>
                  {topPhotos.mostReacted.length > 0 && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-10 sm:h-8 px-2.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive border-destructive/30 cursor-pointer self-start sm:self-auto"
                      onClick={handleResetAllReactions}
                    >
                      <RotateCcw className="size-3.5 mr-1" />
                      <span>Reset All Reactions</span>
                    </Button>
                  )}
                </CardHeader>
                <CardContent className="p-5 pt-0">
                  {topPhotos.mostReacted.length === 0 ? (
                    <div className="py-12 flex flex-col items-center justify-center text-center text-xs text-muted-foreground gap-2">
                      <Heart className="size-8 opacity-40 text-muted-foreground" />
                      <p className="font-medium">No visitor reactions recorded yet.</p>
                      <p className="text-[11px] max-w-sm">When visitors react to public photos or videos using emojis or likes, they will rank here with detailed breakdowns.</p>
                    </div>
                  ) : (
                    <div className="divide-y divide-border/50">
                      {topPhotos.mostReacted.map((photo, index) => (
                        <div
                          key={photo.photoId}
                          className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-3 group hover:bg-muted/40 px-2 rounded-xl transition-colors"
                        >
                          <button
                            type="button"
                            onClick={() => handleOpenPhotoViewer(photo.photoId)}
                            className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-lg"
                          >
                            <span className="text-xs font-bold text-muted-foreground w-4 text-center shrink-0">
                              {index + 1}
                            </span>
                            <MediaThumbnail
                              src={photo.thumbnail}
                              alt={photo.name}
                              type={photo.type}
                              videoSrc={photo.key}
                              className="size-12 rounded-lg border border-border/60"
                            />
                            <div className="min-w-0 flex-1">
                              <h4 className="text-xs font-semibold truncate group-hover:text-primary transition-colors">
                                {photo.name}
                              </h4>

                              {/* Reactions count row */}
                              <div className="flex items-center gap-1.5 mt-1.5 flex-wrap tabular-nums">
                                <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium bg-foreground/10 text-foreground border border-border/60">
                                  {photo.totalReactions} {photo.totalReactions === 1 ? 'reaction' : 'reactions'}
                                </span>
                                {photo.reactions.love > 0 && (
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[11px] bg-muted border border-border/60 text-muted-foreground">
                                    Love {photo.reactions.love}
                                  </span>
                                )}
                                {photo.reactions.fire > 0 && (
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[11px] bg-muted border border-border/60 text-muted-foreground">
                                    Fire {photo.reactions.fire}
                                  </span>
                                )}
                                {photo.reactions.camera > 0 && (
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[11px] bg-muted border border-border/60 text-muted-foreground">
                                    Shot {photo.reactions.camera}
                                  </span>
                                )}
                                {photo.reactions.place > 0 && (
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[11px] bg-muted border border-border/60 text-muted-foreground">
                                    Visit {photo.reactions.place}
                                  </span>
                                )}
                                {photo.reactions.clap > 0 && (
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[11px] bg-muted border border-border/60 text-muted-foreground">
                                    Like {photo.reactions.clap}
                                  </span>
                                )}
                              </div>
                            </div>
                          </button>

                          {/* Secondary metrics & action buttons */}
                          <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
                            <div className="hidden md:flex items-center gap-2 text-[11px] text-muted-foreground mr-2">
                              <span>{photo.viewCount.toLocaleString()} views</span>
                              <span>•</span>
                              <span>{photo.commentCount} comments</span>
                            </div>

                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-10 sm:h-8 px-2.5 text-xs text-muted-foreground hover:text-foreground cursor-pointer"
                              onClick={(e) => handleOpenSingleInsights(photo.photoId, e)}
                            >
                              <TrendingUp className="size-3.5 mr-1" />
                              <span>Insights</span>
                            </Button>

                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              aria-label={`Reset reactions for ${photo.name}`}
                              className="h-10 sm:h-8 px-2.5 text-xs text-muted-foreground hover:text-destructive hover:bg-destructive/10 cursor-pointer"
                              title="Reset reactions for this media"
                              onClick={(e) => handleResetPhotoReactions(photo.photoId, photo.name, e)}
                            >
                              <RotateCcw className="size-3.5" />
                              <span className="sr-only">Reset Reactions</span>
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Rankings Grid: Most Viewed & Most Discussed */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* 1. Public Viewed Media (All viewed media with internal scroll and sort) */}
                <Card className="border-border/80 bg-card shadow-xs flex flex-col">
                  <CardHeader className="p-5 pb-3">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
                      <div>
                        <CardTitle className="text-base font-bold flex items-center gap-2">
                          <span>Public Viewed Media</span>
                          <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20">
                            {sortedViewedPhotos.length} Viewed
                          </span>
                        </CardTitle>
                        <CardDescription className="text-xs mt-1">
                          {viewedSort === "views"
                            ? "Ranked by total public visitor views"
                            : "Ranked by most recent visitor activity"}
                        </CardDescription>
                      </div>

                      {/* Sort Toggle Controls */}
                      <div className="flex items-center self-start sm:self-auto bg-muted/60 p-0.5 rounded-lg border border-border/50 text-xs">
                        <button
                          type="button"
                          onClick={() => setViewedSort("views")}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-[background-color,color] duration-150 cursor-pointer ${
                            viewedSort === "views"
                              ? "bg-background text-foreground shadow-xs"
                              : "text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          Most Viewed
                        </button>
                        <button
                          type="button"
                          onClick={() => setViewedSort("recent")}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-[background-color,color] duration-150 cursor-pointer ${
                            viewedSort === "recent"
                              ? "bg-background text-foreground shadow-xs"
                              : "text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          Recently Viewed
                        </button>
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent className="p-5 pt-0 flex-1 min-h-0">
                    {sortedViewedPhotos.length === 0 ? (
                      <div className="py-12 text-center text-xs text-muted-foreground">
                        No public media views recorded yet.
                      </div>
                    ) : (
                      <div
                        data-lenis-prevent
                        className="max-h-[580px] overflow-y-auto overscroll-contain divide-y divide-border/50 pr-1.5 touch-pan-y scrollbar-thin scrollbar-thumb-muted-foreground/20 hover:scrollbar-thumb-muted-foreground/30"
                      >
                        {sortedViewedPhotos.map((photo, index) => (
                          <div
                            key={photo.photoId}
                            className="flex items-center gap-3 py-3 group hover:bg-muted/40 px-2 rounded-xl transition-colors"
                          >
                            <button
                              type="button"
                              onClick={() => handleOpenPhotoViewer(photo.photoId)}
                              className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-lg"
                            >
                              <span className="text-xs font-bold text-muted-foreground w-6 text-center shrink-0">
                                {index + 1}
                              </span>
                              <MediaThumbnail
                                src={photo.thumbnail}
                                alt={photo.name}
                                type={photo.type}
                                videoSrc={photo.key}
                                className="size-12 rounded-lg border border-border/60"
                              />
                              <div className="min-w-0 flex-1">
                                <h4 className="text-xs font-semibold truncate group-hover:text-primary transition-colors">
                                  {photo.name}
                                </h4>
                                <div className="flex items-center flex-wrap gap-2 mt-1 text-[11px] text-muted-foreground">
                                  <span className="inline-flex items-center gap-1 font-semibold text-primary">
                                    <Eye className="size-3" />
                                    {photo.viewCount.toLocaleString()} views
                                  </span>
                                  {photo.lastViewedAt && (
                                    <>
                                      <span>•</span>
                                      <span
                                        className="inline-flex items-center gap-1 text-muted-foreground"
                                        title={new Date(photo.lastViewedAt).toLocaleString()}
                                      >
                                        <Clock className="size-3" />
                                        {formatRelativeTime(photo.lastViewedAt, locale)}
                                      </span>
                                    </>
                                  )}
                                  {photo.commentCount > 0 && (
                                    <>
                                      <span>•</span>
                                      <span className="inline-flex items-center gap-0.5">
                                        <MessageSquare className="size-3" />
                                        {photo.commentCount}
                                      </span>
                                    </>
                                  )}
                                </div>
                              </div>
                            </button>

                            {/* Single Photo Insights Button */}
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-10 sm:h-8 px-2.5 text-xs text-muted-foreground hover:text-foreground cursor-pointer shrink-0"
                              onClick={(e) => handleOpenSingleInsights(photo.photoId, e)}
                            >
                              <TrendingUp className="size-3.5 mr-1" />
                              <span>Insights</span>
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </CardContent>
                </Card>

                {/* 2. Most Discussed Media */}
                <Card className="border-border/80 bg-card shadow-xs flex flex-col">
                  <CardHeader className="p-5 pb-3">
                    <CardTitle className="text-base font-bold flex items-center justify-between">
                      <span>Most Discussed Media</span>
                      <span className="text-xs font-medium text-muted-foreground">Comments</span>
                    </CardTitle>
                    <CardDescription className="text-xs">
                      Media with highest community responses
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="p-5 pt-0 flex-1 min-h-0">
                    {topPhotos.mostCommented.length === 0 ? (
                      <div className="py-12 text-center text-xs text-muted-foreground">
                        No commented media recorded yet.
                      </div>
                    ) : (
                      <div
                        data-lenis-prevent
                        className="max-h-[580px] overflow-y-auto overscroll-contain divide-y divide-border/50 pr-1.5 touch-pan-y scrollbar-thin scrollbar-thumb-muted-foreground/20 hover:scrollbar-thumb-muted-foreground/30"
                      >
                        {topPhotos.mostCommented.map((photo, index) => (
                          <div
                            key={photo.photoId}
                            className="flex items-center gap-3 py-3 group hover:bg-muted/40 px-2 rounded-xl transition-colors"
                          >
                            <button
                              type="button"
                              onClick={() => handleOpenPhotoViewer(photo.photoId)}
                              className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-lg"
                            >
                              <span className="text-xs font-bold text-muted-foreground w-6 text-center shrink-0">
                                {index + 1}
                              </span>
                              <MediaThumbnail
                                src={photo.thumbnail}
                                alt={photo.name}
                                type={photo.type}
                                videoSrc={photo.key}
                                className="size-12 rounded-lg border border-border/60"
                              />
                              <div className="min-w-0 flex-1">
                                <h4 className="text-xs font-semibold truncate group-hover:text-primary transition-colors">
                                  {photo.name}
                                </h4>
                                <div className="flex items-center gap-2 mt-1 text-[11px] text-muted-foreground">
                                  <span className="inline-flex items-center gap-1 font-semibold text-blue-700 dark:text-blue-400">
                                    <MessageSquare className="size-3" />
                                    {photo.commentCount.toLocaleString()} comments
                                  </span>
                                  <span>•</span>
                                  <span className="inline-flex items-center gap-1">
                                    <Eye className="size-3" />
                                    {photo.viewCount.toLocaleString()} views
                                  </span>
                                </div>
                              </div>
                            </button>

                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-10 sm:h-8 px-2.5 text-xs text-muted-foreground hover:text-foreground cursor-pointer shrink-0"
                              onClick={(e) => handleOpenSingleInsights(photo.photoId, e)}
                            >
                              <TrendingUp className="size-3.5 mr-1" />
                              <span>Insights</span>
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </CardContent>
                </Card>
              </div>
            </>
          ) : null}
        </main>
      </SidebarInset>

      {/* Per-Photo Insights Dialog */}
      <PhotoInsightsDialog
        photoId={selectedPhotoIdForInsights}
        open={insightsDialogOpen}
        onOpenChange={setInsightsDialogOpen}
        onReactionReset={loadAllData}
      />

      {/* Photo Viewer Modal */}
      <PhotoViewer
        open={viewerOpen}
        index={viewerIndex}
        photos={viewerPhotos}
        onBack={() => setViewerOpen(false)}
        onBrowserBack={() => setViewerOpen(false)}
      />

      <AlertDialogDestructive
        open={confirmModal !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmModal(null)
        }}
        title={
          confirmModal?.type === "insights"
            ? "Reset All Insights Statistics?"
            : confirmModal?.type === "allReactions"
              ? "Reset All Gallery Reactions?"
              : "Reset Media Reactions?"
        }
        description={
          confirmModal?.type === "insights"
            ? "This will clear all historical view counts and visitor interaction records."
            : confirmModal?.type === "allReactions"
              ? "This will remove all visitor reactions across every photo and video in the gallery."
              : `This will remove all visitor reactions for "${confirmModal?.photoName ?? "this item"}".`
        }
        confirmText="Reset"
        onConfirm={() => {
          const pending = confirmModal
          setConfirmModal(null)
          if (!pending) return
          if (pending.type === "insights") {
            void executeResetInsights()
          } else if (pending.type === "allReactions") {
            void executeResetAllReactions()
          } else {
            void executeResetPhotoReactions(pending.photoId, pending.photoName)
          }
        }}
      />
    </SidebarProvider>
  )
}
