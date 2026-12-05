/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars */
"use client"

import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react"
import { FolderIcon, MapPin, PinIcon, Play, RefreshCw } from "lucide-react"
import { type RenderComponentProps } from "masonic"
import { useIsMobile } from "@/hooks/use-mobile"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { formatPhotoTakenDate, formatRecycleTime } from "@/lib/date"
import { getThumbHashUrl, getPhotoThumbHashUrl } from "@/lib/thumb-hash"
import { getEffectiveMediaDimensions, getRotatedMediaWrapperProps } from "@/lib/media-orientation"
import { toProxyMediaUrl } from "@/lib/url"
import { PhotoStatusEnum } from "@/server/enums/photo-enum"
import { type PhotoVo } from "@/server/entity/vo/photo"
import { useLocale, useTranslations } from "next-intl"
import { useApp } from "@/app/provider"
import { UserTypeEnum } from "@/server/enums/user-enum"
import { useUserLocation } from "@/hooks/use-user-location"
import { calculateDistance, formatDistance } from "@/lib/geo"
import { PhotoHeartBurst } from "@/components/photo/photo-heart-burst"
import { PhotoQuickPeek } from "@/components/photo/photo-quick-peek"
import { reactionSync } from "@/lib/reaction-sync"
import { trackVisitorMedia } from "@/hooks/use-visitor-tracker"
import { recordPhotoView } from "@/request/insights"

import { type HeroTransitionOrigin } from "@/components/photo/hero-photo-transition"
import { videoCoordinator } from "@/lib/video-autoplay-coordinator"
import { useAdaptivePerformance } from "@/hooks/use-adaptive-performance"
import { prebufferVideo } from "@/lib/video-prebuffer"
import { getIsOffline, notifyConnectionRestored } from "@/lib/network-status"
import { prefetchMediaInSw } from "@/components/pwa/pwa-register"

type TouchHoverCloseRef = {
  current: (() => void) | null
}

type PhotoCardProps = RenderComponentProps<PhotoVo> & {
  selected?: boolean
  selectionActive?: boolean
  onOpen?: (origin?: HeroTransitionOrigin) => void
  onSelectedChange?: (photoId: string, selected: boolean) => void
  onPhotoPin?: (photoId: string, isPinned: boolean) => void
  touchHoverCloseRef?: TouchHoverCloseRef
}

// Format video playback time (e.g. 0:03).
function formatVideoTime(totalSeconds: number): string {
  if (isNaN(totalSeconds) || totalSeconds < 0) return "0:00"
  const m = Math.floor(totalSeconds / 60)
  const s = Math.floor(totalSeconds % 60)
  return `${m}:${s < 10 ? "0" : ""}${s}`
}

// Format photo file size.
function formatPhotoSize(size: number) {
  if (size < 1024) {
    return `${size}B`
  }

  if (size < 1024 * 1024) {
    return `${Math.round(size / 1024)}KB`
  }

  return `${(size / 1024 / 1024).toFixed(1)}MB`
}

// Format photo display name, remove file extension.
function formatPhotoName(name: string) {
  const index = name.lastIndexOf('.')

  return index > 0 ? name.slice(0, index) : name
}

// Global set of prefetched high-res preview URLs to prevent duplicate background downloads
const prefetchedPreviewUrls = new Set<string>()

// Session-level memory cache of successfully loaded and painted thumbnail URLs (LRU bounded to 800 items to protect mobile RAM)
export const loadedThumbnails = new Set<string>()

export function markThumbnailLoaded(url?: string | null): void {
  if (!url) return
  if (loadedThumbnails.size >= 800) {
    const oldest = loadedThumbnails.values().next().value
    if (oldest) loadedThumbnails.delete(oldest)
  }
  loadedThumbnails.add(url)
}

// Track lazy chunk prefetch for instant zero-delay PhotoViewer launch
let isViewerPrefetched = false
function prefetchPhotoViewer() {
  if (isViewerPrefetched || typeof window === "undefined") return
  isViewerPrefetched = true
  import("@/components/photo/photo-viewer").catch(() => {
    isViewerPrefetched = false
  })
}

// Session-level set of photos that have already played their entrance reveal animation
const revealedPhotoIds = new Set<string>()


/**
 * Predictively prefetch a photo's high-resolution preview into browser cache.
 */
function prefetchPhotoHighRes(previewUrl?: string | null) {
  if (!previewUrl || typeof window === "undefined" || prefetchedPreviewUrls.has(previewUrl)) return
  prefetchedPreviewUrls.add(previewUrl)

  // Bound set size to prevent memory leaks during long browsing sessions
  if (prefetchedPreviewUrls.size > 1000) {
    const oldest = prefetchedPreviewUrls.values().next().value
    if (oldest) prefetchedPreviewUrls.delete(oldest)
  }

  const run = () => {
    const img = new Image()
    img.decoding = "async"
    if ("fetchPriority" in img) {
      ;(img as any).fetchPriority = "high"
    }
    img.src = previewUrl
    // Pre-decode directly into GPU raster cache so opening the photo in Lightbox is 0ms instant
    if ("decode" in img) {
      img.decode().catch(() => {})
    }
    // Also warm up PhotoViewer chunk
    prefetchPhotoViewer()
    // Also warm up Service Worker CacheStorage
    prefetchMediaInSw([previewUrl])
  }

  if ("requestIdleCallback" in window) {
    window.requestIdleCallback(run, { timeout: 150 })
  } else {
    setTimeout(run, 0)
  }
}

// Shared singleton IntersectionObserver expanding viewport margin by 55% above and below
// to ensure thumbnails are downloaded and decoded in GPU memory BEFORE scrolling into view (zero black gaps)
type PreloadCallback = () => void
const preloadCallbacks = new Map<Element, PreloadCallback>()
let sharedPreloadObserver: IntersectionObserver | null = null

function getSharedPreloadObserver(): IntersectionObserver | null {
  if (typeof window === "undefined" || !("IntersectionObserver" in window)) return null
  if (!sharedPreloadObserver) {
    sharedPreloadObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const cb = preloadCallbacks.get(entry.target)
            if (cb) {
              cb()
              sharedPreloadObserver?.unobserve(entry.target)
              preloadCallbacks.delete(entry.target)
            }
          }
        }
      },
      {
        rootMargin: "55% 0px 55% 0px", // 55% buffer expansion above and below viewport
        threshold: 0,
      }
    )
  }
  return sharedPreloadObserver
}

function observePreload(element: Element, callback: PreloadCallback): () => void {
  const observer = getSharedPreloadObserver()
  if (!observer) {
    callback()
    return () => {}
  }
  preloadCallbacks.set(element, callback)
  observer.observe(element)
  return () => {
    observer.unobserve(element)
    preloadCallbacks.delete(element)
  }
}

// Rendering a single photo card in a waterfall flow.
export const PhotoCard = memo(function PhotoCard({
  data,
  index,
  width,
  selected = false,
  selectionActive = false,
  onOpen,
  onSelectedChange,
  onPhotoPin,
  touchHoverCloseRef,
}: PhotoCardProps) {
  const { userInfo } = useApp()
  const isAdmin = userInfo?.type === UserTypeEnum.ADMIN
  const t = useTranslations("photos")
  const { coords: userCoords } = useUserLocation()

  // Calculate real-time distance badge if user granted location and photo has GPS
  const distanceBadge = useMemo(() => {
    if (!userCoords || data.latitude == null || data.longitude == null || data.latitude === 999) return null
    const lat = Number(data.latitude)
    const lng = Number(data.longitude)
    if (isNaN(lat) || isNaN(lng)) return null
    const distKm = calculateDistance(userCoords.latitude, userCoords.longitude, lat, lng)
    return formatDistance(distKm)
  }, [userCoords, data.latitude, data.longitude])
  const locale = useLocale()
  const src = data.thumbnail || data.preview || data.key
  const { ratio } = getEffectiveMediaDimensions(data)
  const isVideo = Boolean(data.type?.startsWith("video/"))
  const videoRotationWrapper = useMemo(
    () => (isVideo ? getRotatedMediaWrapperProps(data.rotation) : { deg: 0 as const }),
    [isVideo, data.rotation]
  )
  // Multi-tier fallback src state: thumbnail -> preview -> (photos only: original key)
  const [imageSrc, setImageSrc] = useState<string | null>(() => data.thumbnail || data.preview || (isVideo ? null : data.key) || null)
  // isImageLoaded: Once the high-res image paints, clear the base64 placeholder from DOM styles to free memory
  const initialLoaded = Boolean(imageSrc && loadedThumbnails.has(imageSrc))
  const [isImageLoaded, setIsImageLoaded] = useState(initialLoaded)
  const isDummyThumbHash = !data.thumbHash || data.thumbHash.startsWith("00080204") || data.thumbHash.startsWith("00080205")
  // Bypass ThumbHash hex decoding and canvas drawing if the thumbnail is already painted from memory cache, using fast WeakMap
  const placeholder = useMemo(
    () => (!initialLoaded && !isDummyThumbHash ? getPhotoThumbHashUrl(data, data.thumbHash) : undefined),
    [initialLoaded, data, data.thumbHash, isDummyThumbHash]
  )
  // showTouchHover Record whether floating information is displayed after long pressing on the mobile terminal.
  const [showTouchHover, setShowTouchHover] = useState(false)
  // holdHover Momentarily lock hover information when clicking to open viewer, Avoid instant retraction of zoom animation.
  const [holdHover, setHoldHover] = useState(false)
  // Clean sequential streaming URL for fast, instant autoplay without fragment seeking penalty
  // Priority: dedicated 360p video preview -> fallback to full original key
  const videoStreamUrl = useMemo(() => {
    if (!isVideo) return undefined
    const streamTarget = data.videoPreview || data.key
    if (!streamTarget) return undefined
    const base = streamTarget.startsWith('http') ? streamTarget : toProxyMediaUrl(streamTarget)
    if (!base) return undefined
    return base.split('#')[0]
  }, [isVideo, data.videoPreview, data.key])
  // imageError Record whether all photo URLs failed to load.
  const [imageError, setImageError] = useState(false)
  // isMobile Determine whether the current viewport is the mobile terminal.
  const isMobile = useIsMobile()
  const videoDuration = useMemo(() => {
    if (!isVideo || !data.exif) return null
    try {
      const parsed = JSON.parse(data.exif)
      return parsed.Duration || null
    } catch {
      return null
    }
  }, [isVideo, data.exif])
  const showHover = showTouchHover || holdHover
  // Predictive hover dwell timer (100ms intent window)
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const cardRef = useRef<HTMLDivElement | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const lastTouchEndTimeRef = useRef<number>(0)
  const [isVideoPlaying, setIsVideoPlaying] = useState(false)
  const [isVideoFrameReady, setIsVideoFrameReady] = useState(false)
  const [currentSeconds, setCurrentSeconds] = useState(0)
  const [isTouchPressed, setIsTouchPressed] = useState(false)
  // Adaptive above-the-fold LCP prioritization:
  // Mobile (2-column): first 6 photos load eager & high priority.
  // Desktop (multi-column): first 12 photos load eager & high priority.
  const priorityLimit = isMobile ? 6 : 12
  const isPriority = typeof index === "number" && index < priorityLimit

  // Unified adaptive performance: respects Data Saver, weak cellular (2G/3G), and low battery
  const { isEcoMode, canAutoplayVideo } = useAdaptivePerformance()
  const isConstrainedNetwork = isEcoMode

  // Start video autoplay with WebKit muted compliance
  const startAutoplay = useCallback(() => {
    setIsVideoPlaying(true)
    if (videoRef.current) {
      videoRef.current.muted = true
      // WebKit defaultMuted property ensures iOS permits autoplay
      videoRef.current.defaultMuted = true
      videoRef.current.play().catch(() => {})
    }
  }, [])

  // Ensure video playback triggers reliably when isVideoPlaying becomes true (e.g. in Eco Mode when src mounts)
  useEffect(() => {
    if (!isVideo || !isVideoPlaying) return
    const video = videoRef.current
    if (!video) return

    video.muted = true
    video.defaultMuted = true
    video.play().catch(() => {})
  }, [isVideo, isVideoPlaying])

  // Stop video autoplay and reset playback time
  const stopAutoplay = useCallback(() => {
    setIsVideoPlaying(false)
    setIsVideoFrameReady(false)
    setCurrentSeconds(0)
    if (videoRef.current) {
      videoRef.current.pause()
      try {
        videoRef.current.currentTime = 0
      } catch {}
    }
  }, [])

  // Coordinated Autoplay: maximum 4 concurrent playing videos, batch rotation, and instant stop on scroll
  useEffect(() => {
    if (!isVideo || !cardRef.current || typeof window === "undefined" || !videoCoordinator || !canAutoplayVideo) {
      return
    }

    videoCoordinator.register(data.photoId, cardRef.current, {
      play: startAutoplay,
      pause: stopAutoplay,
    })

    return () => {
      videoCoordinator.unregister(data.photoId)
      if (videoRef.current) {
        videoRef.current.pause()
        videoRef.current.removeAttribute("src")
        videoRef.current.load()
      }
    }
  }, [isVideo, data.photoId, startAutoplay, stopAutoplay])

  const failedUrlsRef = useRef<Set<string>>(new Set())

  // Synchronously reset image source and state during render when photo changes to avoid 1-frame visual glitch
  const prevMediaVersionRef = useRef(`${data.photoId}:${data.thumbnail || ""}:${data.preview || ""}`)
  const currentMediaVersion = `${data.photoId}:${data.thumbnail || ""}:${data.preview || ""}`
  if (prevMediaVersionRef.current !== currentMediaVersion) {
    prevMediaVersionRef.current = currentMediaVersion
    failedUrlsRef.current.clear()
    const nextSrc = data.thumbnail || data.preview || (isVideo ? null : data.key) || null
    setImageSrc(nextSrc)
    setIsImageLoaded(Boolean(nextSrc && loadedThumbnails.has(nextSrc)))
    setImageError(false)
  }

  // Mark image as loaded and memoize in session loadedThumbnails set
  const handleImageLoad = useCallback(() => {
    if (imageSrc) {
      markThumbnailLoaded(imageSrc)
    }
    setIsImageLoaded(true)
    setImageError(false)
    if (getIsOffline()) {
      notifyConnectionRestored()
    }
  }, [imageSrc])

  // Synchronous image ref check for browser in-memory cache hits
  const setImgRef = useCallback((el: HTMLImageElement | null) => {
    imgRef.current = el
    if (el && el.complete && el.naturalWidth > 0) {
      if (imageSrc) {
        markThumbnailLoaded(imageSrc)
      }
      setIsImageLoaded(true)
      setImageError(false)
    }
  }, [imageSrc])

  // Handle graceful image fallback across all media tiers without infinite looping
  const handleImageError = useCallback(() => {
    if (imageSrc) {
      failedUrlsRef.current.add(imageSrc)
    }

    const candidates: string[] = []

    // 1. Direct proxy of current failing URL if it was on an external CDN/gateway
    if (imageSrc && !imageSrc.startsWith('/media/')) {
      const directProxy = toProxyMediaUrl(imageSrc, true)
      if (directProxy) candidates.push(directProxy)
    }

    // 2. Preview
    if (data.preview) {
      candidates.push(data.preview)
      if (!data.preview.startsWith('/media/')) {
        const directPreview = toProxyMediaUrl(data.preview, true)
        if (directPreview) candidates.push(directPreview)
      }
    }

    // 3. Thumbnail (if not tried yet)
    if (data.thumbnail) {
      candidates.push(data.thumbnail)
      if (!data.thumbnail.startsWith('/media/')) {
        const directThumb = toProxyMediaUrl(data.thumbnail, true)
        if (directThumb) candidates.push(directThumb)
      }
    }

    // 4. Original key (for photos only, never video binaries)
    if (!isVideo && data.key) {
      candidates.push(data.key)
      const directKey = toProxyMediaUrl(data.key, true)
      if (directKey) candidates.push(directKey)
    }

    const nextCandidate = candidates.find((c) => c && c !== imageSrc && !failedUrlsRef.current.has(c))

    if (nextCandidate) {
      setImageSrc(nextCandidate)
    } else {
      setImageError(true)
    }
  }, [imageSrc, data.preview, data.thumbnail, data.key, isVideo])

  // Trigger open callback with origin rectangle for Hero expansion transition
  const triggerOpen = useCallback(() => {
    let origin: HeroTransitionOrigin | undefined = undefined
    const elem = imgRef.current || cardRef.current
    if (elem) {
      const rect = elem.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        origin = {
          rect: {
            top: Math.round(rect.top),
            left: Math.round(rect.left),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          },
          src: imageSrc || data.preview || data.thumbnail || (isVideo ? "" : data.key) || "",
          aspectRatio: data.width && data.height ? data.width / data.height : rect.width / rect.height,
        }
      }
    }
    onOpen?.(origin)
  }, [data.width, data.height, data.preview, data.thumbnail, data.key, imageSrc, isVideo, onOpen])

  // Predictive zero-delay hover prefetching and intent-debounced video hover autoplay
  function handleMouseEnter() {
    if (isMobile) return
    prefetchPhotoHighRes(data.preview || data.key)
    prefetchPhotoViewer()
    if (isVideo) {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = setTimeout(() => {
        if (videoStreamUrl) {
          prebufferVideo(videoStreamUrl)
        }
        videoCoordinator?.setHovered(data.photoId)
        hoverTimerRef.current = null
      }, 80)
    }
  }

  // Mobile-friendly gesture & quick peek states
  const [showHeartBurst, setShowHeartBurst] = useState(false)
  const [burstCoords, setBurstCoords] = useState<{ x: number; y: number } | null>(null)
  const [quickPeekOpen, setQuickPeekOpen] = useState(false)
  const lastTapTimeRef = useRef(0)
  const singleTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const touchStartPosRef = useRef<{ x: number; y: number; time: number } | null>(null)
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const isLongPressActiveRef = useRef(false)
  // Track last quick peek dismissal timestamp to completely suppress synthetic clicks
  const lastQuickPeekDismissTimeRef = useRef(0)

  // Clean up pending gesture timers on unmount
  useEffect(() => {
    return () => {
      if (singleTapTimerRef.current) clearTimeout(singleTapTimerRef.current)
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current)
    }
  }, [])

  // Predictive touch-start prefetching and gesture initiation
  function handleTouchStart(e: React.TouchEvent<HTMLDivElement>) {
    prefetchPhotoHighRes(data.preview || data.key)
    prefetchPhotoViewer()
    if (isVideo && videoStreamUrl) {
      prebufferVideo(videoStreamUrl)
    }

    if (selectionActive) return

    // Suppress new gesture if quick peek was just dismissed within 600ms
    if (Date.now() - lastQuickPeekDismissTimeRef.current < 600) return

    const touch = e.touches[0]
    if (!touch) return

    touchStartPosRef.current = {
      x: touch.clientX,
      y: touch.clientY,
      time: Date.now(),
    }
    isLongPressActiveRef.current = false
    setIsTouchPressed(true)

    // Start long-press timer for Quick Peek (280ms)
    if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current)
    longPressTimerRef.current = setTimeout(() => {
      isLongPressActiveRef.current = true
      try {
        if (typeof navigator !== "undefined" && navigator.vibrate) {
          navigator.vibrate(25)
        }
      } catch {}
      setQuickPeekOpen(true)
      if (!isAdmin) {
        recordPhotoView(data.photoId)
      }
      trackVisitorMedia(data.photoId, "view")
    }, 280)
  }

  // Cancel long-press and press feedback immediately if finger moves (user is scrolling)
  function handleTouchMove(e: React.TouchEvent<HTMLDivElement>) {
    if (!touchStartPosRef.current) return
    const touch = e.touches[0]
    if (!touch) return

    const dx = touch.clientX - touchStartPosRef.current.x
    const dy = touch.clientY - touchStartPosRef.current.y

    if (Math.hypot(dx, dy) > 8) {
      setIsTouchPressed(false)
      if (longPressTimerRef.current) {
        clearTimeout(longPressTimerRef.current)
        longPressTimerRef.current = null
      }
    }
  }

  // Process tap, double-tap, or long-press release with optimized 160ms opening latency
  function handleTouchEnd(e: React.TouchEvent<HTMLDivElement>) {
    lastTouchEndTimeRef.current = Date.now()
    setIsTouchPressed(false)
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current)
      longPressTimerRef.current = null
    }

    // Instagram style: When finger is lifted after long-press, immediately close Quick Peek!
    if (isLongPressActiveRef.current || quickPeekOpen) {
      e.preventDefault()
      e.stopPropagation()
      isLongPressActiveRef.current = false
      lastQuickPeekDismissTimeRef.current = Date.now()
      setQuickPeekOpen(false)
      if (singleTapTimerRef.current) {
        clearTimeout(singleTapTimerRef.current)
        singleTapTimerRef.current = null
      }
      return
    }

    // If recently dismissed Quick Peek (< 600ms), suppress any ghost tap or click
    if (Date.now() - lastQuickPeekDismissTimeRef.current < 600) {
      e.preventDefault()
      e.stopPropagation()
      return
    }

    if (selectionActive) return

    // If moved > 12px, it was a scroll gesture
    if (touchStartPosRef.current && e.changedTouches && e.changedTouches[0]) {
      const touch = e.changedTouches[0]
      const dx = touch.clientX - touchStartPosRef.current.x
      const dy = touch.clientY - touchStartPosRef.current.y
      if (Math.hypot(dx, dy) > 12) {
        return
      }
    }

    const now = Date.now()
    const timeSinceLastTap = now - lastTapTimeRef.current

    if (timeSinceLastTap < 190) {
      // Double tap detected!
      lastTapTimeRef.current = 0
      if (singleTapTimerRef.current) {
        clearTimeout(singleTapTimerRef.current)
        singleTapTimerRef.current = null
      }

      // Calculate relative coords for heart burst on card
      const rect = cardRef.current?.getBoundingClientRect()
      if (rect && e.changedTouches && e.changedTouches[0]) {
        setBurstCoords({
          x: e.changedTouches[0].clientX - rect.left,
          y: e.changedTouches[0].clientY - rect.top,
        })
      } else {
        setBurstCoords(null)
      }

      setShowHeartBurst(true)

      // Safe haptic feedback (Instagram double beat)
      try {
        if (typeof navigator !== "undefined" && navigator.vibrate) {
          navigator.vibrate([15, 35, 15])
        }
      } catch {}

      // Trigger reaction if not already loved (exclude Admin from reaction totals)
      const cached = reactionSync.getCached(data.photoId)
      if (!cached?.userReactions?.love && !isAdmin) {
        reactionSync.toggleReaction(data.photoId, "love")
      }
      trackVisitorMedia(data.photoId, "reaction")
      return
    }

    // First tap: ultra-snappy 160ms trigger so double-tap can cancel while eliminating perceived input lag
    lastTapTimeRef.current = now
    if (singleTapTimerRef.current) clearTimeout(singleTapTimerRef.current)
    singleTapTimerRef.current = setTimeout(() => {
      singleTapTimerRef.current = null
      if (Date.now() - lastQuickPeekDismissTimeRef.current < 600) {
        return
      }
      triggerOpen()
    }, 160)
  }

  // Handle touch cancellation (e.g. system alert or interruption)
  function handleTouchCancel() {
    lastTouchEndTimeRef.current = Date.now()
    setIsTouchPressed(false)
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current)
      longPressTimerRef.current = null
    }
    if (isLongPressActiveRef.current || quickPeekOpen) {
      lastQuickPeekDismissTimeRef.current = Date.now()
      setQuickPeekOpen(false)
    }
    isLongPressActiveRef.current = false
  }

  function handleMouseLeave() {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
    if (isVideo && !isMobile) {
      videoCoordinator?.setHovered(null)
    }
  }

  // Toggle the selection status of the current photo.
  function changeSelected(checked: boolean) {
    onSelectedChange?.(data.photoId, checked)
  }

  // Open or select according to current mode when clicking on photo.
  function handlePhotoClick(event: MouseEvent<HTMLElement>) {
    // If long-press quick peek was recently active, NEVER open photo viewer
    if (Date.now() - lastQuickPeekDismissTimeRef.current < 600) {
      event.preventDefault()
      event.stopPropagation()
      return
    }

    if (showTouchHover) {
      event.stopPropagation()
      setShowTouchHover(false)
      if (touchHoverCloseRef) {
        touchHoverCloseRef.current = null
      }
      return
    }

    if (selectionActive) {
      changeSelected(!selected)
      return
    }

    // On touch devices (phones, tablets, iPads, touchscreen laptops), handleTouchEnd processes taps
    if (isMobile || Date.now() - lastTouchEndTimeRef.current < 450) {
      return
    }

    if (isVideo) {
      videoCoordinator?.setHovered(null)
    }

    setHoldHover(true)
    setTimeout(() => setHoldHover(false), 200)
    triggerOpen()
  }

  // Desktop double-click to like
  function handleDoubleClick(event: MouseEvent<HTMLDivElement>) {
    if (selectionActive) return
    event.stopPropagation()

    const rect = cardRef.current?.getBoundingClientRect()
    if (rect) {
      setBurstCoords({
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      })
    } else {
      setBurstCoords(null)
    }

    setShowHeartBurst(true)
    const cached = reactionSync.getCached(data.photoId)
    if (!cached?.userReactions?.love && !isAdmin) {
      reactionSync.toggleReaction(data.photoId, "love")
    }
    trackVisitorMedia(data.photoId, "reaction")
  }

  // Block system menu when long pressing photo to prevent default iOS / Android context menu.
  function handlePhotoContextMenu(event: MouseEvent<HTMLDivElement>) {
    if (window.innerWidth >= 1024) {
      return
    }

    event.preventDefault()

    if (showTouchHover) {
      setShowTouchHover(false)
      if (touchHoverCloseRef) {
        touchHoverCloseRef.current = null
      }
      return
    }

    touchHoverCloseRef?.current?.()
    setShowTouchHover(true)

    if (touchHoverCloseRef) {
      touchHoverCloseRef.current = () => setShowTouchHover(false)
    }
  }

  // Reveal animation should only play once per photo during a user's session
  const isAlreadyRevealed = revealedPhotoIds.has(data.photoId)
  useEffect(() => {
    if (data.photoId && !revealedPhotoIds.has(data.photoId)) {
      revealedPhotoIds.add(data.photoId)
      // Keep memory bounded during large browsing sessions
      if (revealedPhotoIds.size > 2000) {
        const oldest = revealedPhotoIds.values().next().value
        if (oldest) revealedPhotoIds.delete(oldest)
      }
    }
  }, [data.photoId])

  // Only play cascade wave reveal on initial mount of the first-screen items on desktop.
  // Never play opacity: 0 reveal animation during scroll or on mobile, which created black voids!
  const shouldAnimateReveal = !isAlreadyRevealed && isPriority && !isMobile
  const cardHeight = Math.max(1, Math.round(width * ratio))
  const staggerDelay = shouldAnimateReveal ? Math.min(240, ((index ?? 0) % 12) * 20) : 0

  return (
    <div
      ref={cardRef}
      className={[
        "group relative overflow-hidden houdini-smooth-card touch-press-feedback [content-visibility:auto] touch-manipulation",
        isTouchPressed ? "scale-[0.98] brightness-95" : "",
        shouldAnimateReveal ? "cascade-wave-card" : "",
      ].join(" ")}
      onContextMenu={handlePhotoContextMenu}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchCancel}
      onDoubleClick={handleDoubleClick}
      style={{
        width,
        height: cardHeight,
        contain: "paint layout",
        contentVisibility: "auto",
        ["containIntrinsicSize" as string]: `auto ${width}px ${cardHeight}px`,
        transform: "translateZ(0)",
        willChange: "auto",
        ["--card-stagger" as string]: shouldAnimateReveal ? `${staggerDelay}ms` : undefined,
        backgroundColor: placeholder && !imageError ? undefined : "rgba(128,128,128,0.08)",
        backgroundImage: isImageLoaded || imageError ? undefined : (placeholder ? `url("${placeholder}")` : undefined),
        backgroundSize: "cover",
        backgroundPosition: "center",
        // Dynamic Layout Stability CSS Custom Properties (CLS = 0.000)
        ["--aspect-ratio" as string]: `${ratio}`,
        ["--intrinsic-width" as string]: `${width}px`,
        ["--intrinsic-height" as string]: `${cardHeight}px`,
      }}
    >
      {!imageError && (
        <button
          type="button"
          onClick={handlePhotoClick}
          aria-label={data.name || (isVideo ? "Video" : "Photo")}
          className="absolute inset-0 z-[2] block size-full cursor-pointer bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
        >
          <span className="sr-only">{data.name || (isVideo ? "Open video" : "Open photo")}</span>
        </button>
      )}
      {isVideo ? (
        <div
          className="absolute inset-0 flex items-center justify-center overflow-hidden bg-cover bg-center"
          style={{
            backgroundColor: placeholder && !imageError ? undefined : "rgba(128,128,128,0.08)",
            backgroundImage: isImageLoaded || imageError ? undefined : (placeholder ? `url("${placeholder}")` : undefined),
            ...videoRotationWrapper.parentStyle,
          }}
        >
          <div className="relative size-full" style={videoRotationWrapper.innerStyle}>
            <video
              ref={videoRef}
              src={(isEcoMode || isMobile) && !isVideoPlaying ? undefined : videoStreamUrl}
              muted
              playsInline
              loop
              crossOrigin="anonymous"
              preload={isVideoPlaying ? "auto" : "none"}
              onPlaying={() => setIsVideoFrameReady(true)}
              onWaiting={() => setIsVideoFrameReady(false)}
              onTimeUpdate={(e) => {
                const video = e.currentTarget
                const cur = video.currentTime
                // Max preview limit: 10s. Rewind and loop back to 0s to conserve user bandwidth
                if (cur >= 10) {
                  video.currentTime = 0
                  setCurrentSeconds(0)
                  video.play().catch(() => {})
                  return
                }
                const sec = Math.floor(cur)
                setCurrentSeconds((prev) => (prev !== sec ? sec : prev))
              }}
              className="absolute inset-0 h-full w-full object-cover pointer-events-none"
            />
            {/* Static thumbnail overlay - persists until video frames are actually rendering to prevent black screens */}
            {imageSrc && !imageError && (
              <img
                ref={setImgRef}
                src={imageSrc}
                loading={isPriority ? "eager" : "lazy"}
                fetchPriority={isPriority ? "high" : "low"}
                decoding={isImageLoaded ? "sync" : "async"}
                sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33.3vw, 25vw"
                alt=""
                draggable={false}
                className={[
                  "absolute inset-0 h-full w-full object-cover transition-opacity duration-300 pointer-events-none select-none",
                  isImageLoaded && (!isVideoPlaying || !isVideoFrameReady) ? "opacity-100" : "opacity-0",
                  selectionActive ? "" : "group-hover:scale-[1.035]",
                  showHover && !selectionActive ? "scale-[1.035]" : "",
                ].join(" ")}
                onError={handleImageError}
                onLoad={handleImageLoad}
              />
            )}
          </div>
          <div className="absolute inset-0 bg-black/15 pointer-events-none" />
        </div>
      ) : imageError ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            failedUrlsRef.current.clear()
            setImageError(false)
            setIsImageLoaded(false)
            const fallbackSrc = toProxyMediaUrl(data.thumbnail || data.preview || (isVideo ? null : data.key), true) || data.thumbnail || data.preview || null
            setImageSrc(fallbackSrc)
          }}
          className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-1.5 p-3 text-center text-xs text-muted-foreground bg-muted/90 cursor-pointer hover:bg-muted active:scale-95 transition-all select-none group/err focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
          aria-label="Image failed to load. Activate to retry."
        >
          <div className="flex size-8 items-center justify-center rounded-full bg-background/90 border border-border/60 group-hover/err:border-primary/50 transition-colors">
            <RefreshCw className="size-4 text-muted-foreground group-hover/err:text-primary transition-colors" aria-hidden="true" />
          </div>
          <span className="font-medium text-[11px] leading-tight text-foreground">
            {t("imageLoadFailed") || "Failed to load"}
          </span>
          <span className="text-[10px] text-muted-foreground underline">
            Tap to retry
          </span>
        </button>
      ) : (
        <img
          ref={setImgRef}
          src={imageSrc ?? undefined}
          loading={isPriority ? "eager" : "lazy"}
          fetchPriority={isPriority ? "high" : "low"}
          decoding={isImageLoaded ? "sync" : "async"}
          sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33.3vw, 25vw"
          alt=""
          draggable={false}
          className={[
            "absolute inset-0 h-full w-full object-cover spring-zoom-img select-none transition-opacity duration-300",
            isImageLoaded ? "opacity-100" : "opacity-0",
            selectionActive ? "" : "group-hover:scale-[1.035]",
            showHover && !selectionActive ? "scale-[1.035]" : "",
          ].join(" ")}
          onError={handleImageError}
          onLoad={handleImageLoad}
        />
      )}
      {selected && (
        <div className="pointer-events-none absolute inset-0 bg-black/60" />
      )}
      {/* Pinned Photo Badge (Visible to all in album view) */}
      {data.isPinned && (
        <div
          className="absolute top-2 left-2 z-10 flex items-center gap-1 rounded-full bg-primary/90 text-primary-foreground backdrop-blur-md px-2 py-0.5 text-[11px] font-semibold shadow-md border border-primary/20 elastic-pop-badge"
          title="Pinned in album (Top priority)"
        >
          <PinIcon className="size-3 fill-current rotate-45" />
          <span>Pinned</span>
        </div>
      )}
      {/* Real-time Distance Badge from Current User Location */}
      {distanceBadge && (
        <div
          className="absolute z-10 flex items-center gap-1 rounded-full bg-black/75 text-emerald-400 backdrop-blur-md px-2 py-0.5 text-[10px] font-semibold border border-emerald-500/30 shadow-xs pointer-events-none transition-all"
          style={{
            top: data.isPinned ? "2.2rem" : "0.5rem",
            left: "0.5rem",
          }}
          title={`Distance: ${distanceBadge} away from you`}
        >
          <MapPin className="size-2.5 text-emerald-400 shrink-0" />
          <span>{distanceBadge}</span>
        </div>
      )}
      {/* Video Duration Badge */}
      {isVideo && (
        <div
          className={`pointer-events-none absolute top-2 right-2 z-10 flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold border transition-all ${
            isVideoPlaying && isVideoFrameReady
              ? "bg-emerald-950/90 text-emerald-300 border-emerald-500/50"
              : "bg-black/80 text-white border-white/20"
          }`}
          title={`Video ${videoDuration ? `(${videoDuration})` : ""}`}
        >
          <Play className="size-2.5 fill-current text-emerald-400" aria-hidden="true" />
          <span className="tabular-nums">
            {isVideoPlaying && isVideoFrameReady
              ? `${formatVideoTime(currentSeconds)} / ${videoDuration || formatVideoTime(videoRef.current?.duration || 0)}`
              : videoDuration || "Video"}
          </span>
        </div>
      )}
      {/* Center Play Overlay on Hover / Active */}
      {isVideo && !selectionActive && (
        <div
          className={[
            "pointer-events-none absolute inset-0 flex items-center justify-center transition-all duration-300 z-10",
            showHover ? "opacity-100 scale-100" : "opacity-0 scale-90",
          ].join(" ")}
        >
          <div className="flex size-11 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-md border border-white/25 shadow-xl">
            <Play className="size-5 fill-current ml-0.5 text-emerald-400" />
          </div>
        </div>
      )}
      {data.status === PhotoStatusEnum.DELETE && (
        <div
          className="pointer-events-none absolute top-[7px] left-[7px] z-10 text-base font-semibold text-white"
          style={{
            filter: "drop-shadow(0 1px 2px rgba(0,0,0,0.4)) drop-shadow(0 0 1px rgba(0,0,0,0.3))",
          }}
        >
          {formatRecycleTime(data.recycleTime, locale)}
        </div>
      )}
      {isAdmin && (
        <div
          className={[
            "pointer-events-auto absolute top-0 right-0 z-10 flex size-10 items-start justify-end p-1.5 opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-focus-within:opacity-100",
            selected || selectionActive || showHover ? "opacity-100" : "",
          ].join(" ")}
          onClick={(event) => event.stopPropagation()}
        >
          <Checkbox
            aria-label={`Select ${isVideo ? "video" : "photo"} ${data.name}`}
            checked={selected}
            className="!size-5 rounded-full border-0 !bg-white/45 data-[state=checked]:!bg-[#e5e5e5] data-[state=checked]:!text-black [&_svg]:!size-3.5"
            onCheckedChange={(checked) => changeSelected(checked === true)}
          />
        </div>
      )}
      {!selectionActive && (
        <div
          className={[
            "pointer-events-none absolute inset-0 bg-[linear-gradient(to_bottom,rgba(0,0,0,0.20),rgba(0,0,0,0.05)_24%,rgba(0,0,0,0.10)_58%,rgba(0,0,0,0.50))] opacity-0 transition-opacity duration-300 group-hover:opacity-100 group-focus-within:opacity-100",
            showHover ? "opacity-100" : "",
          ].join(" ")}
        />
      )}
      {/* Dynamic Ambient Color Bloom on Hover (Subtle 20% opacity) */}
      {placeholder && !selectionActive && (
        <div
          className={[
            "pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-500 group-hover:opacity-100 z-[1] mix-blend-screen overflow-hidden",
            showHover ? "opacity-100" : "",
          ].join(" ")}
          aria-hidden
        >
          <div
            className="absolute inset-[-15%] blur-xl opacity-[0.10] scale-110 pointer-events-none transition-transform duration-700 ease-out group-hover:scale-120"
            style={{
              backgroundImage: `url("${placeholder}")`,
              backgroundSize: "cover",
              backgroundPosition: "center",
              filter: "saturate(1.8) contrast(1.1)",
            }}
          />
        </div>
      )}
      {/* Admin Pin/Unpin Action Button (In Album View) */}
      {isAdmin && onPhotoPin && !selectionActive && !selected && (
        <Button
          type="button"
          size="icon-sm"
          className={[
            "absolute right-2 bottom-1.5 z-10 size-9 md:size-8 rounded-full bg-black/55 opacity-0 transition-all duration-200 hover:bg-black/75 group-hover:opacity-100 group-focus-within:opacity-100 cursor-pointer",
            data.isPinned
              ? "text-amber-400 opacity-100 bg-black/70"
              : ["text-white/90", isMobile && !showHover ? "pointer-events-none" : ""].join(" "),
            showHover ? "opacity-100 pointer-events-auto" : "",
          ].join(" ")}
          onClick={(event) => {
            event.stopPropagation()
            onPhotoPin(data.photoId, Boolean(data.isPinned))
          }}
          aria-label={data.isPinned ? `Unpin ${data.name} from album` : `Pin ${data.name} to album top`}
          title={data.isPinned ? "Unpin from album" : "Pin to the top of album (Maximum 3 items)"}
        >
          <PinIcon className={`size-3.5 rotate-45 ${data.isPinned ? "fill-amber-400 text-amber-400" : "text-white"}`} aria-hidden="true" />
        </Button>
      )}
      {!selectionActive && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[3] p-2.5 pr-2.5 pb-2.5 text-white">
          <div className="**:duration-300">
            {data.albums && data.albums.length > 0 && (
              <div className={["mb-1.5 flex flex-wrap items-center gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-300", showHover ? "opacity-100" : ""].join(" ")}>
                {data.albums.map((album) => (
                  <span
                    key={album.albumId}
                    className="inline-flex items-center gap-1 rounded-full bg-black/75 text-amber-300 px-2 py-0.5 text-[11px] font-medium border border-amber-400/35 truncate max-w-[170px]"
                    title={`Album: ${album.name}`}
                  >
                    <FolderIcon className="size-3 text-amber-400 shrink-0 fill-amber-400/20" aria-hidden="true" />
                    <span className="truncate">{album.name}</span>
                  </span>
                ))}
              </div>
            )}
            <h3 className={["mb-1 truncate text-sm font-medium opacity-0 group-hover:opacity-100 group-focus-within:opacity-100", showHover ? "opacity-100" : ""].join(" ")}>
              {formatPhotoName(data.name)}
            </h3>
            <div className="mb-1 flex justify-start">
              <span className={["text-xs text-white/90 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100", showHover ? "opacity-100" : ""].join(" ")}>
                {formatPhotoTakenDate(data.takenTime, locale)}
              </span>
            </div>
            <div className={["flex flex-wrap justify-start gap-1 text-xs text-white/90 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100", showHover ? "opacity-100" : ""].join(" ")}>
              <span>{data.typeDesc.toUpperCase()}</span>
              <span> • </span>
              <span>
                {isVideo ? (data.width && data.height ? `${data.width} × ${data.height}` : "Video") : `${data.width} × ${data.height}`}
              </span>
              {
                isMobile ? (
                  <div>{formatPhotoSize(data.size)}</div>
                ) : (
                  <>
                    <span> • </span>
                    <span>{formatPhotoSize(data.size)}</span>
                  </>
                )
              }
            </div>
          </div>
        </div>
      )}
      {/* Mobile Instagram-Style Double-Tap Heart Burst */}
      <PhotoHeartBurst
        show={showHeartBurst}
        coords={burstCoords}
        size={72}
        onComplete={() => setShowHeartBurst(false)}
      />

      {/* iOS / Instagram Style Haptic Long-Press Quick Peek */}
      <PhotoQuickPeek
        photo={quickPeekOpen ? data : null}
        open={quickPeekOpen}
        onClose={() => {
          lastQuickPeekDismissTimeRef.current = Date.now()
          setQuickPeekOpen(false)
        }}
        distanceBadge={distanceBadge}
      />
    </div>
  )
})
