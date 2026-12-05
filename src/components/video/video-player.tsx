"use client"

import React, { memo, useCallback, useEffect, useRef, useState } from "react"
import {
  Play,
  Pause,
  Volume2,
  VolumeX,
  Maximize,
  Minimize,
  RotateCcw,
  MessageSquare,
  CircleAlertIcon,
  Loader2,
  Wifi,
  WifiOff,
  Sun,
  PictureInPicture2,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { getRotatedMediaWrapperProps, isQuarterTurnRotation } from "@/lib/media-orientation"
import { formatVideoDuration } from "@/lib/video-compress"
import { toProxyMediaUrl } from "@/lib/url"
import { PhotoReactions } from "@/components/photo/photo-reactions"
import { AnalogFilmStripCompact } from "@/components/photo/analog-film-strip"
import { getIsOffline, notifyConnectionRestored } from "@/lib/network-status"
import { useWakeLock } from "@/hooks/use-wake-lock"
import { useAdaptivePerformance } from "@/hooks/use-adaptive-performance"
import { VideoAmbientGlow } from "./video-ambient-glow"

// Module-level map to store the exact playback timestamp per media item across view toggles and re-renders
const globalVideoPositions = new Map<string, number>()

export interface VideoPlayerProps {
  src: string
  poster?: string
  alt?: string
  autoPlay?: boolean
  isActive?: boolean
  className?: string
  photoId?: string
  exif?: string | null
  defaultRotation?: number
  isCinematicMode?: boolean
  ambientMode?: boolean
  onScrubbingChange?: (isScrubbing: boolean) => void
  onOpenComments?: () => void
  onOpenInfo?: () => void
  controlsVisible?: boolean
  onControlsVisibleChange?: (visible: boolean) => void
  onEnded?: () => void
  onFullscreenChange?: (isFullscreen: boolean) => void
  hasThumbnails?: boolean
}

export const VideoPlayer = memo(function VideoPlayer({
  src,
  poster,
  alt = "Video",
  autoPlay = false,
  isActive = true,
  className,
  photoId,
  exif,
  defaultRotation = 0,
  isCinematicMode = false,
  ambientMode: ambientModeProp,
  onScrubbingChange,
  onOpenComments,
  onOpenInfo,
  controlsVisible: controlsVisibleProp,
  onControlsVisibleChange,
  onEnded,
  onFullscreenChange,
  hasThumbnails = false,
}: VideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const timelineTrackRef = useRef<HTMLDivElement>(null)
  const volumeInputRef = useRef<HTMLInputElement>(null)
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const previewVideoRef = useRef<HTMLVideoElement>(null)
  const previewSeekTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const isScrubbingRef = useRef(false)
  const isSeekingRef = useRef(false)
  const scrubTimeRef = useRef(0)
  const wasPlayingRef = useRef(false)
  const seekDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const seekSafetyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [isPlaying, setIsPlaying] = useState(false)
  const [videoResolution, setVideoResolution] = useState<string | null>(null)

  useEffect(() => {
    setVideoResolution(null)
  }, [src])

  // Hold Screen Wake Lock during active playback to prevent display sleeping on mobile & laptops
  useWakeLock(isPlaying)

  // Cellular data saver and low-battery adaptive performance guards
  const { isDataSaver, isEcoMode, canAutoplayVideo } = useAdaptivePerformance()
  const effectiveAutoPlay = autoPlay && canAutoplayVideo
  const videoPreload: "none" | "metadata" | "auto" = isDataSaver ? "none" : isEcoMode ? "metadata" : "auto"
  const previewPreload: "none" | "metadata" | "auto" = isDataSaver ? "none" : isEcoMode ? "none" : "metadata"
  const [currentTime, setCurrentTime] = useState(0)
  const [scrubTime, setScrubTime] = useState(0)
  const [hoverTime, setHoverTime] = useState<number | null>(null)
  const [isHoveringTimeline, setIsHoveringTimeline] = useState(false)
  const [previewX, setPreviewX] = useState<number | null>(null)
  const [duration, setDuration] = useState(0)
  const [bufferedPercent, setBufferedPercent] = useState(0)
  const [isMuted, setIsMuted] = useState(false)
  const [volume, setVolume] = useState(1)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [isPipActive, setIsPipActive] = useState(false)

  // Listen for Picture-in-Picture state transitions
  useEffect(() => {
    const video = videoRef.current
    if (!video) return

    const handleEnterPip = () => setIsPipActive(true)
    const handleLeavePip = () => setIsPipActive(false)

    video.addEventListener("enterpictureinpicture", handleEnterPip)
    video.addEventListener("leavepictureinpicture", handleLeavePip)

    return () => {
      video.removeEventListener("enterpictureinpicture", handleEnterPip)
      video.removeEventListener("leavepictureinpicture", handleLeavePip)
    }
  }, [])

  const togglePip = useCallback(async () => {
    const video = videoRef.current
    if (!video) return

    try {
      if (document.pictureInPictureElement === video) {
        await document.exitPictureInPicture()
      } else if (video.requestPictureInPicture) {
        await video.requestPictureInPicture()
      } else if ((video as any).webkitSetPresentationMode) {
        const mode = (video as any).webkitPresentationMode === "picture-in-picture" ? "inline" : "picture-in-picture"
        ;(video as any).webkitSetPresentationMode(mode)
      }
    } catch (err) {
      console.warn("Picture-in-Picture request failed:", err)
    }
  }, [])
  const isControlled = controlsVisibleProp !== undefined
  const [internalShowControls, setInternalShowControls] = useState(true)
  const showControls = isControlled ? controlsVisibleProp : internalShowControls

  // Dispatch visibility update to both local state and parent PhotoViewer
  const updateControlsVisibility = useCallback((visible: boolean) => {
    setInternalShowControls(visible)
    if (isActive) {
      onControlsVisibleChange?.(visible)
    }
  }, [isActive, onControlsVisibleChange])

  // Dynamic video ambient glow state (persisted across sessions via localStorage)
  const [internalAmbientEnabled, setInternalAmbientEnabled] = useState<boolean>(() => {
    if (typeof window === "undefined") return true
    try {
      const saved = localStorage.getItem("naypict_video_ambient_mode")
      return saved !== null ? saved === "true" : true
    } catch {
      return true
    }
  })

  const ambientEnabled = ambientModeProp !== undefined ? ambientModeProp : internalAmbientEnabled

  const toggleAmbient = useCallback(() => {
    setInternalAmbientEnabled((prev) => {
      const next = !prev
      try {
        localStorage.setItem("naypict_video_ambient_mode", String(next))
      } catch {}
      return next
    })
  }, [])

  const [isScrubbing, setIsScrubbing] = useState(false)
  const [showCenterIcon, setShowCenterIcon] = useState(false)
  const [centerIconState, setCenterIconState] = useState<"play" | "pause">("play")
  const [isBuffering, setIsBuffering] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [hasFirstFrame, setHasFirstFrame] = useState(false)
  const [rawIsVideoLandscape, setRawIsVideoLandscape] = useState<boolean | null>(null)
  const isVideoLandscape = rawIsVideoLandscape === null
    ? false
    : (isQuarterTurnRotation(defaultRotation) ? !rawIsVideoLandscape : rawIsVideoLandscape)
  const videoMediaRotationWrapper = React.useMemo(
    () => getRotatedMediaWrapperProps(defaultRotation),
    [defaultRotation]
  )
  const [isScreenPortrait, setIsScreenPortrait] = useState(false)
  const [isOnline, setIsOnline] = useState(() => (typeof navigator !== "undefined" ? navigator.onLine : true))
  const [isSlowBuffering, setIsSlowBuffering] = useState(false)
  const slowBufferTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Track online/offline status and automatically resume video when connection returns
  useEffect(() => {
    if (typeof window === "undefined") return

    const handleOnline = () => {
      setIsOnline(true)
      if (getIsOffline()) {
        notifyConnectionRestored()
      }
      const video = videoRef.current
      if (video && (video.paused || video.readyState < 2)) {
        video.load()
        if (effectiveAutoPlay) {
          video.play().catch(() => {})
        }
      }
    }

    const handleOffline = () => {
      setIsOnline(false)
      setIsBuffering(false)
    }

    window.addEventListener("online", handleOnline)
    window.addEventListener("offline", handleOffline)

    return () => {
      window.removeEventListener("online", handleOnline)
      window.removeEventListener("offline", handleOffline)
    }
  }, [effectiveAutoPlay])

  // Track slow buffering / network congestion during video loading
  useEffect(() => {
    if (slowBufferTimerRef.current) {
      clearTimeout(slowBufferTimerRef.current)
      slowBufferTimerRef.current = null
    }

    if (isBuffering || isLoading) {
      slowBufferTimerRef.current = setTimeout(() => {
        setIsSlowBuffering(true)
      }, 3500)
    } else {
      setIsSlowBuffering(false)
    }

    return () => {
      if (slowBufferTimerRef.current) {
        clearTimeout(slowBufferTimerRef.current)
        slowBufferTimerRef.current = null
      }
    }
  }, [isBuffering, isLoading])

  // Track mobile device viewport orientation dynamically
  useEffect(() => {
    const updateOrientation = () => {
      if (typeof window !== "undefined") {
        setIsScreenPortrait(window.innerHeight > window.innerWidth)
      }
    }
    updateOrientation()
    window.addEventListener("resize", updateOrientation)
    window.addEventListener("orientationchange", updateOrientation)
    return () => {
      window.removeEventListener("resize", updateOrientation)
      window.removeEventListener("orientationchange", updateOrientation)
    }
  }, [])

  const isMobileClient = typeof window !== "undefined" && (
    window.innerWidth < 768 ||
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
  )
  const shouldRotateMobile = isFullscreen && !isCinematicMode && isMobileClient && isVideoLandscape && isScreenPortrait

  // Notify parent component of fullscreen state changes (e.g. to disable Lightbox swipe gestures while in video fullscreen)
  useEffect(() => {
    onFullscreenChange?.(isFullscreen)
  }, [isFullscreen, onFullscreenChange])

  // Reset video loading & buffering state when media source changes, and trigger immediate aggressive pre-buffering
  useEffect(() => {
    setIsLoading(true)
    setIsBuffering(false)
    setHasFirstFrame(false)
    setIsPlaying(false)
    if (videoRef.current) {
      videoRef.current.load()
    }
  }, [src])

  // Reset idle timer to hide controls after 2.8s of inactivity while playing (synchronized with PhotoViewer overlay)
  const pingActivity = useCallback(() => {
    updateControlsVisibility(true)
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current)
      idleTimerRef.current = null
    }
    if (isPlaying && !isScrubbingRef.current) {
      idleTimerRef.current = setTimeout(() => {
        if (!isScrubbingRef.current) {
          updateControlsVisibility(false)
        }
      }, 2800)
    }
  }, [isPlaying, updateControlsVisibility])

  useEffect(() => {
    pingActivity()
    return () => {
      if (idleTimerRef.current) {
        clearTimeout(idleTimerRef.current)
        idleTimerRef.current = null
      }
    }
  }, [isPlaying, isScrubbing, pingActivity])

  // Instantly pause video & audio when slide becomes inactive (swiped away to left or right)
  useEffect(() => {
    const video = videoRef.current
    if (!video) return

    if (!isActive) {
      video.pause()
      setIsPlaying(false)
      setIsBuffering(false)
    } else if (effectiveAutoPlay) {
      setIsBuffering(true)
      void video.play().then(() => {
        setIsPlaying(true)
        setIsBuffering(false)
        setIsLoading(false)
      }).catch(() => {
        // Fallback to muted autoplay if browser autoplay policy blocks unmuted audio
        video.muted = true
        setIsMuted(true)
        void video.play().then(() => {
          setIsPlaying(true)
          setIsBuffering(false)
          setIsLoading(false)
        }).catch(() => {
          setIsBuffering(false)
        })
      })
    }
  }, [isActive, effectiveAutoPlay])

  // Stop video and release media decoder on unmount
  useEffect(() => {
    return () => {
      const video = videoRef.current
      if (video) {
        video.pause()
        video.removeAttribute("src")
        video.load()
      }
      const previewVideo = previewVideoRef.current
      if (previewVideo) {
        previewVideo.pause()
        previewVideo.removeAttribute("src")
        previewVideo.load()
      }
      if (seekDebounceTimerRef.current) {
        clearTimeout(seekDebounceTimerRef.current)
        seekDebounceTimerRef.current = null
      }
      if (seekSafetyTimerRef.current) {
        clearTimeout(seekSafetyTimerRef.current)
        seekSafetyTimerRef.current = null
      }
      if (previewSeekTimerRef.current) {
        clearTimeout(previewSeekTimerRef.current)
        previewSeekTimerRef.current = null
      }
    }
  }, [])


  // Play / Pause toggle with immediate buffering indicator and center badge ripple
  const togglePlay = useCallback(() => {
    const video = videoRef.current
    if (!video) return

    if (video.paused || video.ended) {
      setIsBuffering(true)
      void video.play().then(() => {
        setIsPlaying(true)
        setIsBuffering(false)
        setIsLoading(false)
        setCenterIconState("play")
        setShowCenterIcon(true)
        setTimeout(() => setShowCenterIcon(false), 500)
      }).catch((err) => {
        setIsBuffering(false)
        console.warn("Video playback error:", err)
      })
      // Reset idle timer when starting playback
      if (idleTimerRef.current) {
        clearTimeout(idleTimerRef.current)
        idleTimerRef.current = null
      }
      updateControlsVisibility(true)
      idleTimerRef.current = setTimeout(() => {
        if (!isScrubbingRef.current) {
          updateControlsVisibility(false)
        }
      }, 2800)
    } else {
      video.pause()
      setIsPlaying(false)
      setIsBuffering(false)
      setCenterIconState("pause")
      setShowCenterIcon(true)
      setTimeout(() => setShowCenterIcon(false), 500)
      // Cancel idle timer so controls remain visible while paused
      if (idleTimerRef.current) {
        clearTimeout(idleTimerRef.current)
        idleTimerRef.current = null
      }
      updateControlsVisibility(true)
    }
  }, [updateControlsVisibility])

  // Time update and buffer progress
  const handleTimeUpdate = useCallback(() => {
    const video = videoRef.current
    if (!video || isScrubbingRef.current || isSeekingRef.current || video.seeking) return
    setCurrentTime(video.currentTime)
    if (video.currentTime > 0) {
      setHasFirstFrame(true)
      setIsLoading(false)
      setIsBuffering(false)
      const mediaKey = photoId || src
      if (mediaKey) {
        globalVideoPositions.set(mediaKey, video.currentTime)
      }
    }

    if (video.buffered.length > 0 && video.duration > 0) {
      const bufferedEnd = video.buffered.end(video.buffered.length - 1)
      setBufferedPercent((bufferedEnd / video.duration) * 100)
    }
  }, [photoId, src])

  const handleLoadedMetadata = useCallback(() => {
    const video = videoRef.current
    if (!video) return
    setDuration(video.duration || 0)
    if (video.videoWidth && video.videoHeight) {
      setRawIsVideoLandscape(video.videoWidth > video.videoHeight)
      const shortEdge = Math.min(video.videoWidth, video.videoHeight)
      if (shortEdge >= 2160) {
        setVideoResolution("4K")
      } else if (shortEdge >= 1080) {
        setVideoResolution("1080p")
      } else if (shortEdge >= 720) {
        setVideoResolution("720p")
      } else if (shortEdge > 0) {
        setVideoResolution(`${shortEdge}p`)
      }
    }
    setIsLoading(false)

    // Seamlessly restore playback timestamp across mode transitions (e.g. cinematic mode or remount)
    const mediaKey = photoId || src
    const savedTime = mediaKey ? globalVideoPositions.get(mediaKey) : undefined
    if (savedTime && savedTime > 0 && Math.abs(video.currentTime - savedTime) > 0.3) {
      video.currentTime = savedTime
      setCurrentTime(savedTime)
    }

    if (effectiveAutoPlay) {
      setIsBuffering(true)
      void video.play().then(() => {
        setIsPlaying(true)
        setIsBuffering(false)
        setIsLoading(false)
      }).catch(() => {
        setIsBuffering(false)
      })
    }
  }, [effectiveAutoPlay, photoId, src])

  // Mute / Unmute toggle
  const toggleMute = useCallback(() => {
    const video = videoRef.current
    if (!video) return
    video.muted = !video.muted
    setIsMuted(video.muted)
    if (!video.muted && volume === 0) {
      setVolume(0.8)
      video.volume = 0.8
    }
    pingActivity()
  }, [pingActivity, volume])

  // Volume slider change
  const handleVolumeChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    e.stopPropagation()
    const video = videoRef.current
    if (!video) return
    const newVol = parseFloat(e.target.value)
    video.volume = newVol
    setVolume(newVol)
    video.muted = newVol === 0
    setIsMuted(newVol === 0)
    pingActivity()
  }, [pingActivity])

  const handleVolumeStart = useCallback((e?: React.SyntheticEvent | Event) => {
    e?.stopPropagation()
    isScrubbingRef.current = true
    setIsScrubbing(true)
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current)
      idleTimerRef.current = null
    }
    updateControlsVisibility(true)
  }, [updateControlsVisibility])

  const handleVolumeEnd = useCallback((e?: React.SyntheticEvent | Event) => {
    e?.stopPropagation()
    isScrubbingRef.current = false
    setIsScrubbing(false)
    pingActivity()
  }, [pingActivity])

  // Native & Adaptive Fullscreen toggle supporting mobile (iOS Safari, Android Chrome, Samsung) and PC/Desktop
  const toggleFullscreen = useCallback(async () => {
    const video = videoRef.current
    const container = containerRef.current
    if (!video || !container) return

    // 1. Check if browser supports Element Fullscreen API (Android Chrome, Samsung Internet, Firefox, Desktop browsers)
    const supportsElementFullscreen = Boolean(
      container.requestFullscreen ||
      (container as any).webkitRequestFullscreen
    )

    // 2. On iOS Safari / iPhone / WebKit mobile without Element Fullscreen support:
    // Launch Apple's native video fullscreen player directly.
    // This avoids WebKit's broken compositing bug (blank black screen caused by nested fixed/rotated containers in transformed slides)
    if (!supportsElementFullscreen && typeof (video as any).webkitEnterFullscreen === "function") {
      try {
        ;(video as any).webkitEnterFullscreen()
        pingActivity()
        return
      } catch (err) {
        console.warn("webkitEnterFullscreen error:", err)
      }
    }

    const isCurrentlyFullscreen = isFullscreen || Boolean(
      document.fullscreenElement ||
      (document as any).webkitFullscreenElement
    )

    if (isCurrentlyFullscreen) {
      try {
        if (document.exitFullscreen) {
          await document.exitFullscreen()
        } else if ((document as any).webkitExitFullscreen) {
          await (document as any).webkitExitFullscreen()
        }
      } catch {}
      try {
        const screenAny = typeof screen !== "undefined" ? (screen as any) : null
        if (screenAny?.orientation?.unlock) {
          screenAny.orientation.unlock()
        }
      } catch {}
      setIsFullscreen(false)
      pingActivity()
      return
    }

    // Entering Fullscreen mode on devices supporting container fullscreen (Android, PC, Mac)
    setIsFullscreen(true)

    // Request native container fullscreen (supported on Android Chrome, Samsung Internet, Firefox, desktop browsers)
    try {
      if (container.requestFullscreen) {
        await container.requestFullscreen()
      } else if ((container as any).webkitRequestFullscreen) {
        await (container as any).webkitRequestFullscreen()
      }
    } catch {}

    // On mobile devices with orientation lock support (e.g. Android Chrome, Samsung Internet):
    // If video is landscape, attempt physical orientation lock
    if (isMobileClient && isVideoLandscape) {
      try {
        const screenAny = typeof screen !== "undefined" ? (screen as any) : null
        if (screenAny?.orientation?.lock) {
          await screenAny.orientation.lock("landscape").catch(() => {
            return screenAny.orientation.lock("landscape-primary").catch(() => {})
          })
        }
      } catch {}
    }

    pingActivity()
  }, [isFullscreen, isMobileClient, isVideoLandscape, pingActivity])

  // Prevent background body scrolling while in fullscreen mode
  useEffect(() => {
    if (isFullscreen && typeof document !== "undefined") {
      const originalOverflow = document.body.style.overflow
      document.body.style.overflow = "hidden"
      return () => {
        document.body.style.overflow = originalOverflow
      }
    }
  }, [isFullscreen])

  // Handle escape key to exit fullscreen smoothly
  useEffect(() => {
    if (!isFullscreen) return

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        toggleFullscreen()
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => {
      window.removeEventListener("keydown", handleKeyDown)
    }
  }, [isFullscreen, toggleFullscreen])

  // Synchronize fullscreen state changes from native browser events
  // Strictly verifies document.fullscreenElement === containerRef.current so Lightbox Cinematic Mode (document.documentElement) is not confused with Video Fullscreen
  useEffect(() => {
    const handleFullscreenStateChange = () => {
      const isOurContainer = Boolean(
        (document.fullscreenElement && document.fullscreenElement === containerRef.current) ||
        ((document as any).webkitFullscreenElement && (document as any).webkitFullscreenElement === containerRef.current)
      )
      if (isOurContainer) {
        setIsFullscreen(true)
      } else {
        if (isFullscreen) {
          setIsFullscreen(false)
          try {
            const screenAny = typeof screen !== "undefined" ? (screen as any) : null
            if (screenAny?.orientation?.unlock) {
              screenAny.orientation.unlock()
            }
          } catch {}
        }
      }
    }

    const video = videoRef.current
    const handleWebkitVideoEndFullscreen = () => {
      setIsFullscreen(false)
    }

    document.addEventListener("fullscreenchange", handleFullscreenStateChange)
    document.addEventListener("webkitfullscreenchange", handleFullscreenStateChange)
    if (video) {
      video.addEventListener("webkitendfullscreen", handleWebkitVideoEndFullscreen)
    }

    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenStateChange)
      document.removeEventListener("webkitfullscreenchange", handleFullscreenStateChange)
      if (video) {
        video.removeEventListener("webkitendfullscreen", handleWebkitVideoEndFullscreen)
      }
    }
  }, [])

  // 1. MediaSession API integration for OS-level media controls (macOS, iOS, Android, Windows)
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return
    if (!videoRef.current || !isActive) return

    const video = videoRef.current
    const title = alt || "NayPict Video"

    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title,
        artist: "NayPict Media Player",
        album: "NayPict Collection",
        artwork: poster
          ? [
              { src: poster, sizes: "512x512", type: "image/jpeg" },
              { src: poster, sizes: "256x256", type: "image/jpeg" },
            ]
          : [],
      })

      navigator.mediaSession.setActionHandler("play", () => {
        video.play().catch(() => {})
      })
      navigator.mediaSession.setActionHandler("pause", () => {
        video.pause()
      })
      navigator.mediaSession.setActionHandler("seekbackward", (details) => {
        const offset = details.seekOffset || 10
        video.currentTime = Math.max(0, video.currentTime - offset)
      })
      navigator.mediaSession.setActionHandler("seekforward", (details) => {
        const offset = details.seekOffset || 10
        video.currentTime = Math.min(video.duration || 0, video.currentTime + offset)
      })
      navigator.mediaSession.setActionHandler("seekto", (details) => {
        if (details.seekTime !== undefined && details.seekTime !== null) {
          video.currentTime = details.seekTime
        }
      })
    } catch (err) {
      console.warn("[MediaSession] Error registering media session:", err)
    }

    return () => {
      try {
        navigator.mediaSession.setActionHandler("play", null)
        navigator.mediaSession.setActionHandler("pause", null)
        navigator.mediaSession.setActionHandler("seekbackward", null)
        navigator.mediaSession.setActionHandler("seekforward", null)
        navigator.mediaSession.setActionHandler("seekto", null)
      } catch {}
    }
  }, [alt, poster, isActive])

  // Sync mediaSession playback state and position state
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return
    try {
      navigator.mediaSession.playbackState = isPlaying ? "playing" : "paused"
      if ("setPositionState" in navigator.mediaSession && duration > 0) {
        navigator.mediaSession.setPositionState({
          duration: Math.max(0, duration),
          playbackRate: videoRef.current?.playbackRate || 1,
          position: Math.max(0, Math.min(duration, currentTime)),
        })
      }
    } catch {}
  }, [isPlaying, duration, currentTime])

  // 7. Auto-pause video when user switches browser tabs or minimizes window
  const wasPlayingBeforeTabHiddenRef = useRef(false)
  useEffect(() => {
    if (typeof document === "undefined") return

    const handleVisibilityChange = () => {
      const video = videoRef.current
      if (!video) return

      if (document.hidden) {
        if (!video.paused) {
          wasPlayingBeforeTabHiddenRef.current = true
          video.pause()
        }
      } else {
        if (wasPlayingBeforeTabHiddenRef.current && isActive) {
          wasPlayingBeforeTabHiddenRef.current = false
          video.play().catch(() => {})
        }
      }
    }

    document.addEventListener("visibilitychange", handleVisibilityChange)
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange)
    }
  }, [isActive])

  // Dedicated helper to commit seeking on video element safely
  const seekVideo = useCallback((targetTime: number) => {
    const video = videoRef.current
    if (!video || isNaN(targetTime) || !isFinite(targetTime)) return

    const clampedTime = Math.max(0, Math.min(targetTime, duration > 0 ? duration : targetTime))

    isSeekingRef.current = true
    setIsBuffering(true)
    setCurrentTime(clampedTime)
    video.currentTime = clampedTime

    const mediaKey = photoId || src
    if (mediaKey) {
      globalVideoPositions.set(mediaKey, clampedTime)
    }

    if (seekSafetyTimerRef.current) {
      clearTimeout(seekSafetyTimerRef.current)
    }
    seekSafetyTimerRef.current = setTimeout(() => {
      isSeekingRef.current = false
      setIsBuffering(false)
    }, 2500)
  }, [duration, photoId, src])

  // Calculate video target time from pointer client coordinates (supports standard view and 90deg rotated mobile view)
  const calculateTimeFromPointer = useCallback((clientX: number, clientY: number): number | null => {
    const track = timelineTrackRef.current
    if (!track || !duration || duration <= 0) return null

    const rect = track.getBoundingClientRect()
    if (shouldRotateMobile) {
      if (rect.height <= 0) return null
      const offsetY = Math.max(0, Math.min(clientY - rect.top, rect.height))
      const percent = Math.max(0, Math.min(offsetY / rect.height, 1))
      return Math.max(0, Math.min(percent * duration, duration))
    } else {
      if (rect.width <= 0) return null
      const offsetX = Math.max(0, Math.min(clientX - rect.left, rect.width))
      const percent = Math.max(0, Math.min(offsetX / rect.width, 1))
      return Math.max(0, Math.min(percent * duration, duration))
    }
  }, [duration, shouldRotateMobile])

  const handleScrubberPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation()
    const video = videoRef.current
    if (!video || !duration || duration <= 0) return

    wasPlayingRef.current = !video.paused
    if (wasPlayingRef.current) {
      video.pause()
    }

    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {}

    isScrubbingRef.current = true
    setIsScrubbing(true)
    onScrubbingChange?.(true)

    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current)
      idleTimerRef.current = null
    }
    updateControlsVisibility(true)

    const targetTime = calculateTimeFromPointer(e.clientX, e.clientY)
    if (targetTime !== null) {
      scrubTimeRef.current = targetTime
      setScrubTime(targetTime)
      seekVideo(targetTime)
    }

    const track = timelineTrackRef.current
    if (track) {
      const rect = track.getBoundingClientRect()
      const cardWidth = isVideoLandscape
        ? (typeof window !== "undefined" && window.innerWidth < 640 ? 144 : 176)
        : (typeof window !== "undefined" && window.innerWidth < 640 ? 88 : 110)
      if (shouldRotateMobile) {
        const clampedY = Math.max(cardWidth / 2 + 4, Math.min(e.clientY - rect.top, rect.height - cardWidth / 2 - 4))
        setPreviewX(clampedY)
      } else {
        const clampedX = Math.max(cardWidth / 2 + 4, Math.min(e.clientX - rect.left, rect.width - cardWidth / 2 - 4))
        setPreviewX(clampedX)
      }
    }
  }, [calculateTimeFromPointer, duration, isVideoLandscape, onScrubbingChange, seekVideo, shouldRotateMobile, updateControlsVisibility])

  const handleScrubberPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation()

    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current)
      idleTimerRef.current = null
    }
    updateControlsVisibility(true)

    const targetTime = calculateTimeFromPointer(e.clientX, e.clientY)
    if (targetTime === null) return

    const track = timelineTrackRef.current
    if (track) {
      const rect = track.getBoundingClientRect()
      const cardWidth = isVideoLandscape
        ? (typeof window !== "undefined" && window.innerWidth < 640 ? 144 : 176)
        : (typeof window !== "undefined" && window.innerWidth < 640 ? 88 : 110)
      if (shouldRotateMobile) {
        const clampedY = Math.max(cardWidth / 2 + 4, Math.min(e.clientY - rect.top, rect.height - cardWidth / 2 - 4))
        setPreviewX(clampedY)
      } else {
        const clampedX = Math.max(cardWidth / 2 + 4, Math.min(e.clientX - rect.left, rect.width - cardWidth / 2 - 4))
        setPreviewX(clampedX)
      }
    }

    if (isScrubbingRef.current) {
      scrubTimeRef.current = targetTime
      setScrubTime(targetTime)

      if (seekDebounceTimerRef.current) {
        clearTimeout(seekDebounceTimerRef.current)
      }
      seekDebounceTimerRef.current = setTimeout(() => {
        if (isScrubbingRef.current) {
          seekVideo(scrubTimeRef.current)
        }
      }, 50)
    } else if (e.pointerType === "mouse") {
      setHoverTime(targetTime)
      setIsHoveringTimeline(true)
    }
  }, [calculateTimeFromPointer, isVideoLandscape, seekVideo, shouldRotateMobile, updateControlsVisibility])

  const handleScrubberPointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!isScrubbingRef.current) return
    e.stopPropagation()

    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {}

    if (seekDebounceTimerRef.current) {
      clearTimeout(seekDebounceTimerRef.current)
      seekDebounceTimerRef.current = null
    }

    let finalTime = scrubTimeRef.current
    if (typeof e.clientX === "number" && typeof e.clientY === "number") {
      const calculated = calculateTimeFromPointer(e.clientX, e.clientY)
      if (calculated !== null) {
        finalTime = calculated
      }
    }

    isScrubbingRef.current = false
    setIsScrubbing(false)
    setIsHoveringTimeline(false)
    setHoverTime(null)
    setPreviewX(null)
    onScrubbingChange?.(false)

    seekVideo(finalTime)

    const video = videoRef.current
    if (video && wasPlayingRef.current) {
      void video.play().catch(() => {})
    }

    pingActivity()
  }, [calculateTimeFromPointer, onScrubbingChange, pingActivity, seekVideo])

  const handleScrubberPointerEnter = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && duration > 0) {
      setIsHoveringTimeline(true)
      const targetTime = calculateTimeFromPointer(e.clientX, e.clientY)
      if (targetTime !== null) {
        setHoverTime(targetTime)
        const track = timelineTrackRef.current
        if (track) {
          const rect = track.getBoundingClientRect()
          const cardWidth = isVideoLandscape
            ? (typeof window !== "undefined" && window.innerWidth < 640 ? 144 : 176)
            : (typeof window !== "undefined" && window.innerWidth < 640 ? 88 : 110)
          if (shouldRotateMobile) {
            const clampedY = Math.max(cardWidth / 2 + 4, Math.min(e.clientY - rect.top, rect.height - cardWidth / 2 - 4))
            setPreviewX(clampedY)
          } else {
            const clampedX = Math.max(cardWidth / 2 + 4, Math.min(e.clientX - rect.left, rect.width - cardWidth / 2 - 4))
            setPreviewX(clampedX)
          }
        }
      }
    }
  }, [calculateTimeFromPointer, duration, isVideoLandscape, shouldRotateMobile])

  const handleScrubberPointerLeave = useCallback(() => {
    if (!isScrubbingRef.current) {
      setIsHoveringTimeline(false)
      setHoverTime(null)
      setPreviewX(null)
    }
  }, [])

  const previewTime = isScrubbing ? scrubTime : hoverTime
  const previewPercent = duration > 0 && previewTime !== null ? (previewTime / duration) * 100 : 0

  const handlePreviewLoadedMetadata = useCallback(() => {
    const pVid = previewVideoRef.current
    if (pVid && previewTime !== null && isFinite(previewTime)) {
      pVid.currentTime = Math.max(0, Math.min(previewTime, duration > 0 ? duration : previewTime))
    }
  }, [duration, previewTime])

  // Synchronize miniature preview video frame with scrub / hover timestamp
  useEffect(() => {
    if ((!isScrubbing && !isHoveringTimeline) || previewTime === null) return
    const pVid = previewVideoRef.current
    if (!pVid) return

    if (previewSeekTimerRef.current) {
      clearTimeout(previewSeekTimerRef.current)
    }
    previewSeekTimerRef.current = setTimeout(() => {
      if (pVid && isFinite(previewTime) && !isNaN(previewTime)) {
        pVid.currentTime = Math.max(0, Math.min(previewTime, duration > 0 ? duration : previewTime))
      }
    }, 35)

    return () => {
      if (previewSeekTimerRef.current) {
        clearTimeout(previewSeekTimerRef.current)
        previewSeekTimerRef.current = null
      }
    }
  }, [previewTime, isScrubbing, isHoveringTimeline, duration])

  // Keyboard controls (Space = play/pause, Left/Right = 5s skip, M = mute)
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement ||
          target instanceof HTMLSelectElement ||
          target.isContentEditable)
      ) {
        return
      }

      if ((e.key === " " || e.code === "Space") && !(target instanceof HTMLButtonElement)) {
        e.preventDefault()
        togglePlay()
      } else if (e.key === "ArrowLeft") {
        e.preventDefault()
        const video = videoRef.current
        if (video) {
          seekVideo(Math.max(0, video.currentTime - 5))
        }
        pingActivity()
      } else if (e.key === "ArrowRight") {
        e.preventDefault()
        const video = videoRef.current
        if (video) {
          seekVideo(Math.min(duration, video.currentTime + 5))
        }
        pingActivity()
      } else if (e.key === "m" || e.key === "M") {
        e.preventDefault()
        toggleMute()
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [togglePlay, toggleMute, duration, pingActivity])

  // Keep controls alive on mouse move while controls are visible and video is playing
  const handleMouseMove = useCallback(() => {
    if (showControls) {
      if (idleTimerRef.current) {
        clearTimeout(idleTimerRef.current)
        idleTimerRef.current = null
      }
      if (isPlaying && !isScrubbingRef.current) {
        idleTimerRef.current = setTimeout(() => {
          if (!isScrubbingRef.current) {
            updateControlsVisibility(false)
          }
        }, 2800)
      }
    }
  }, [showControls, isPlaying, updateControlsVisibility])

  // Toggle controls overlay visibility on screen click without toggling playback (synchronized with PhotoViewer)
  const handleScreenClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation()
    const next = !showControls
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current)
      idleTimerRef.current = null
    }
    updateControlsVisibility(next)
    if (next && isPlaying && !isScrubbingRef.current) {
      // Reset auto-hide timer when revealing controls while playing
      idleTimerRef.current = setTimeout(() => {
        if (!isScrubbingRef.current) {
          updateControlsVisibility(false)
        }
      }, 2800)
    }
  }, [showControls, isPlaying, updateControlsVisibility])

  const displayTime = isScrubbing ? scrubTime : currentTime
  const progressPercent = duration > 0 ? (displayTime / duration) * 100 : 0

  return (
    <div
      ref={containerRef}
      className={cn(
        "group relative flex items-center justify-center w-full h-full select-none overflow-hidden bg-black transition-all duration-300",
        className
      )}
      style={
        isFullscreen && !isCinematicMode
          ? {
              position: "fixed",
              inset: 0,
              width: "100vw",
              height: "100dvh",
              zIndex: 99999,
              background: "#000",
            }
          : undefined
      }
      onMouseMove={handleMouseMove}
    >
      {/* Inner Rotatable Player Surface */}
      <div
        className="relative flex items-center justify-center w-full h-full transition-all duration-300"
        style={
          shouldRotateMobile
            ? {
                position: "absolute",
                top: "50%",
                left: "50%",
                width: typeof window !== "undefined" ? `${window.innerHeight}px` : "100dvh",
                height: typeof window !== "undefined" ? `${window.innerWidth}px` : "100vw",
                transform: "translate(-50%, -50%) rotate(90deg)",
                transformOrigin: "center center",
              }
            : undefined
        }
      >
      {/* Dynamic Cinema Ambient Glow (100% Client-Side GPU Canvas) */}
      <VideoAmbientGlow
        videoRef={videoRef}
        isPlaying={isPlaying}
        poster={poster}
        enabled={ambientEnabled}
        isActive={isActive}
        className={cn(
          hasThumbnails && !isFullscreen && !isCinematicMode ? "pb-12 md:pb-16" : ""
        )}
      />

      {/* Poster + Video Surface Rotatable for Admin Default Orientation (keeps controls upright) */}
      <div
        className={cn(
          "relative flex items-center justify-center w-full h-full transition-[padding] duration-300",
          hasThumbnails && !isFullscreen && !isCinematicMode ? "pb-12 md:pb-16" : ""
        )}
      >
        <div
          className="relative flex items-center justify-center size-full overflow-hidden"
          style={videoMediaRotationWrapper.parentStyle}
        >
          <div
            className="relative flex items-center justify-center size-full transition-transform duration-300"
            style={videoMediaRotationWrapper.innerStyle}
          >
            {/* Visual Poster Overlay: Stays visible until video decodes and renders first frame */}
            {poster && (
              <img
                src={poster}
                alt={alt}
                className={cn(
                  "absolute inset-0 size-full object-contain pointer-events-none transition-opacity duration-300 z-[5]",
                  hasFirstFrame ? "opacity-0 pointer-events-none" : "opacity-100"
                )}
                aria-hidden="true"
              />
            )}

            {/* Native HTML5 Video Element with Full Mobile Compatibility */}
            <video
              ref={videoRef}
              src={src}
              poster={poster}
              playsInline
              webkit-playsinline="true"
              preload={videoPreload}
              crossOrigin="anonymous"
              className="relative z-[10] max-h-full max-w-full object-contain cursor-pointer"
              onTimeUpdate={handleTimeUpdate}
              onLoadedMetadata={handleLoadedMetadata}
              onLoadStart={() => setIsLoading(true)}
              onLoadedData={() => {
                setIsLoading(false)
                setHasFirstFrame(true)
                if (!isOnline) setIsOnline(true)
                if (getIsOffline()) {
                  notifyConnectionRestored()
                }
              }}
              onWaiting={() => setIsBuffering(true)}
              onPlaying={() => {
                setIsPlaying(true)
                setIsBuffering(false)
                setIsLoading(false)
                setHasFirstFrame(true)
                if (!isOnline) setIsOnline(true)
                if (getIsOffline()) {
                  notifyConnectionRestored()
                }
              }}
              onCanPlay={() => {
                setIsBuffering(false)
                setIsLoading(false)
                setHasFirstFrame(true)
              }}
              onSeeking={() => {
                isSeekingRef.current = true
                setIsBuffering(true)
              }}
              onSeeked={() => {
                if (seekSafetyTimerRef.current) {
                  clearTimeout(seekSafetyTimerRef.current)
                  seekSafetyTimerRef.current = null
                }
                isSeekingRef.current = false
                setIsBuffering(false)
                setHasFirstFrame(true)
                const video = videoRef.current
                if (video && !isScrubbingRef.current) {
                  setCurrentTime(video.currentTime)
                  const mediaKey = photoId || src
                  if (mediaKey && video.currentTime > 0) {
                    globalVideoPositions.set(mediaKey, video.currentTime)
                  }
                }
              }}
              onPlay={() => setIsPlaying(true)}
              onPause={() => setIsPlaying(false)}
              onEnded={() => {
                const mediaKey = photoId || src
                if (mediaKey) {
                  globalVideoPositions.delete(mediaKey)
                }
                setIsPlaying(false)
                updateControlsVisibility(true)
                onEnded?.()
              }}
              onError={() => {
                setIsLoading(false)
                setIsBuffering(false)
                if (typeof navigator !== "undefined" && !navigator.onLine) {
                  setIsOnline(false)
                }
              }}
              aria-label={alt}
            />
          </div>
        </div>
      </div>

      {/* Transparent Clickable Screen Backdrop for Toggling Overlay Controls */}
      <div
        className="absolute inset-0 z-[15] cursor-pointer"
        onClick={handleScreenClick}
      />

      {/* Center Play/Pause, Connection Status & Buffering Indicator */}
      <div
        className={cn(
          "pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 transition-all duration-300",
          isLoading || isBuffering || !isOnline || isSlowBuffering
            ? "opacity-100 scale-100"
            : showCenterIcon
            ? "opacity-100 scale-100"
            : showControls
            ? "opacity-90 scale-100"
            : "opacity-0 scale-75 pointer-events-none"
        )}
      >
        {!isOnline ? (
          <div className="flex flex-col items-center justify-center gap-2.5 pointer-events-auto animate-in fade-in zoom-in-95 duration-200">
            <div className="flex size-16 sm:size-20 items-center justify-center rounded-full bg-rose-950/75 text-white backdrop-blur-xl border border-rose-500/30 shadow-2xl shadow-black/80">
              <WifiOff className="size-8 sm:size-10 text-rose-400" />
            </div>
            <div className="flex items-center gap-2 px-4 py-1.5 rounded-full bg-rose-950/90 backdrop-blur-md border border-rose-500/30 text-rose-200 text-xs font-semibold tracking-wide shadow-xl">
              <span className="size-2 rounded-full bg-rose-400 animate-ping" />
              <span>Connection Lost — Waiting for network...</span>
            </div>
          </div>
        ) : isSlowBuffering ? (
          <div className="flex flex-col items-center justify-center gap-2.5 pointer-events-auto animate-in fade-in zoom-in-95 duration-200">
            <div className="flex size-16 sm:size-20 items-center justify-center rounded-full bg-amber-950/75 text-white backdrop-blur-xl border border-amber-500/30 shadow-2xl shadow-black/80">
              <Loader2 className="size-8 sm:size-10 animate-spin text-amber-400" />
            </div>
            <div className="flex items-center gap-2 px-4 py-1.5 rounded-full bg-amber-950/90 backdrop-blur-md border border-amber-500/30 text-amber-200 text-xs font-medium tracking-wide shadow-xl">
              <Wifi className="size-3.5 text-amber-400 animate-pulse" />
              <span>Slow connection detected. Buffering video...</span>
            </div>
          </div>
        ) : isLoading || isBuffering ? (
          <div className="flex flex-col items-center justify-center gap-2.5 pointer-events-auto">
            <div className="flex size-16 sm:size-20 items-center justify-center rounded-full bg-black/65 text-white backdrop-blur-xl border border-white/25 shadow-2xl shadow-black/80">
              <Loader2 className="size-8 sm:size-10 animate-spin text-emerald-400" />
            </div>
            <div className="flex items-center gap-2 px-3.5 py-1 rounded-full bg-black/80 backdrop-blur-md border border-white/15 text-white text-xs font-medium tracking-wide shadow-xl">
              <span className="size-1.5 rounded-full bg-emerald-400 animate-ping" />
              <span>{isLoading ? "Loading video..." : "Buffering..."}</span>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              togglePlay()
            }}
            className={cn(
              "flex size-16 sm:size-20 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-xl border border-white/20 shadow-2xl transition-transform active:scale-90 hover:scale-105 hover:bg-black/75 cursor-pointer",
              showCenterIcon || showControls ? "pointer-events-auto" : "pointer-events-none"
            )}
            aria-label={isPlaying ? "Pause video" : "Play video"}
          >
            {isPlaying ? (
              <Pause className="size-8 sm:size-10 fill-current" />
            ) : (
              <Play className="size-8 sm:size-10 fill-current ml-1" />
            )}
          </button>
        )}
      </div>

      {/* Exit Fullscreen Floating Button (Visible in fullscreen mode) */}
      {isFullscreen && !isCinematicMode && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            toggleFullscreen()
          }}
          className={cn(
            "absolute top-2.5 left-2.5 md:top-3.5 md:left-3.5 z-30 flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-black/75 backdrop-blur-md text-white border border-white/20 shadow-xl transition-all duration-300 cursor-pointer hover:bg-black/90 active:scale-95",
            showControls ? "opacity-100 translate-y-0" : "opacity-0 -translate-y-2 pointer-events-none"
          )}
          aria-label="Exit Fullscreen"
        >
          <Minimize className="size-4 text-emerald-400" />
          <span className="text-xs font-semibold tracking-wide">Exit</span>
        </button>
      )}

      {/* Top Floating Tag */}
      <div
        className={cn(
          "absolute top-2.5 md:top-3.5 z-20 flex items-center gap-1.5 rounded-full bg-black/75 px-2.5 py-1 text-xs font-semibold text-white/95 border border-white/10 transition-all duration-300",
          isFullscreen && !isCinematicMode ? "left-24 md:left-28" : "left-13 md:left-15",
          showControls ? "opacity-100" : "opacity-0 pointer-events-none"
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <span className="size-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
        <span>{videoResolution || "Video"}</span>
      </div>

      {/* Bottom Floating Control Bar */}
      <div
        className={cn(
          "absolute inset-x-0 z-30 flex flex-col justify-end p-3 sm:p-5 bg-gradient-to-t from-black/85 via-black/40 to-transparent transition-all duration-300",
          hasThumbnails && !isFullscreen && !isCinematicMode ? "bottom-12 md:bottom-16" : "bottom-0",
          showControls ? "opacity-100 translate-y-0" : "opacity-0 translate-y-3 pointer-events-none"
        )}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => {
          e.stopPropagation()
          pingActivity()
        }}
        onMouseMove={pingActivity}
        onPointerMove={pingActivity}
      >
        {/* Quick Interaction Bar (Reactions, Comments, Info) - Stacked cleanly above Scrubber with zero overlap */}
        {photoId && !isCinematicMode && !isFullscreen && (
          <div
            className={cn(
              "flex flex-col items-start gap-1.5 mb-2.5 sm:mb-3 pointer-events-auto max-w-full transition-opacity duration-200",
              isScrubbing ? "opacity-0 pointer-events-none" : "opacity-100"
            )}
            onClick={(e) => {
              e.stopPropagation()
              pingActivity()
            }}
            onPointerDown={(e) => {
              e.stopPropagation()
              pingActivity()
            }}
          >
            {/* 35mm Analog Film Strip HUD Badge (Positioned directly above Reaction Bar) */}
            {exif && onOpenInfo && (
              <AnalogFilmStripCompact
                exif={exif}
                onClick={onOpenInfo}
              />
            )}

            <div className="flex items-center gap-1 sm:gap-1.5 p-1 rounded-full bg-neutral-950/85 backdrop-blur-xl border border-white/15 shadow-2xl shadow-black/60 shrink-0 max-w-full overflow-x-auto no-scrollbar">
              <div className="flex items-center pl-0.5 sm:pl-1">
                <PhotoReactions photoId={photoId} compact />
              </div>

              {(onOpenComments || (onOpenInfo && !exif)) && (
                <div className="h-4 w-px bg-white/20 my-auto shrink-0" />
              )}

              {/* Comment Trigger Button */}
              {onOpenComments && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    pingActivity()
                    onOpenComments()
                  }}
                  className="group flex items-center gap-1.5 px-2.5 sm:px-3 py-1 rounded-full text-xs font-semibold text-white bg-white/10 hover:bg-white/20 active:scale-95 transition-all duration-200 border border-white/10 cursor-pointer shrink-0"
                  aria-label="Open Comments"
                >
                  <MessageSquare className="size-3.5 text-emerald-400 transition-transform group-hover:scale-110" />
                  <span className="tracking-wide text-[11px] sm:text-xs">Comment</span>
                </button>
              )}

              {/* Info Trigger Button */}
              {onOpenInfo && !exif && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    pingActivity()
                    onOpenInfo()
                  }}
                  className="flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-full text-xs font-medium text-white/75 hover:text-white hover:bg-white/15 active:scale-95 transition-all duration-200 cursor-pointer shrink-0"
                  aria-label="Video Details"
                >
                  <CircleAlertIcon className="size-3.5 text-white/80" />
                  <span className="text-[10px] sm:text-[11px] font-medium">Info</span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* Timeline Scrubber with Floating Thumbnail Preview */}
        <div
          ref={timelineTrackRef}
          role="slider"
          tabIndex={showControls ? 0 : -1}
          aria-label="Video timeline scrubber"
          aria-valuemin={0}
          aria-valuemax={duration || 100}
          aria-valuenow={Math.round(displayTime)}
          className="relative flex items-center w-full h-8 mb-1 group/scrubber cursor-pointer touch-none select-none py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white rounded-sm"
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") {
              e.preventDefault()
              e.stopPropagation()
              seekVideo(Math.max(0, displayTime - 5))
              pingActivity()
            } else if (e.key === "ArrowRight") {
              e.preventDefault()
              e.stopPropagation()
              seekVideo(Math.min(duration, displayTime + 5))
              pingActivity()
            }
          }}
          onPointerDown={handleScrubberPointerDown}
          onPointerMove={handleScrubberPointerMove}
          onPointerUp={handleScrubberPointerUp}
          onPointerCancel={handleScrubberPointerUp}
          onPointerEnter={handleScrubberPointerEnter}
          onPointerLeave={handleScrubberPointerLeave}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Floating Thumbnail Preview Tooltip (Shown on scrub or hover) */}
          {(isScrubbing || isHoveringTimeline) && previewTime !== null && duration > 0 && (
            <div
              className="absolute bottom-[calc(100%+8px)] -translate-x-1/2 pointer-events-none z-30 flex flex-col items-center transition-opacity duration-150 animate-in fade-in zoom-in-95"
              style={{
                left: previewX !== null ? `${previewX}px` : `${Math.min(Math.max(previewPercent, 0), 100)}%`,
              }}
            >
              <div
                className={cn(
                  "relative overflow-hidden rounded-lg border border-white/25 bg-black/90 shadow-2xl backdrop-blur-md flex items-center justify-center",
                  isVideoLandscape
                    ? "w-36 h-20 sm:w-44 sm:h-25"
                    : "w-20 h-36 sm:w-24 sm:h-42"
                )}
              >
                {/* Miniature Video Frame Preview */}
                <video
                  ref={previewVideoRef}
                  src={src}
                  muted
                  playsInline
                  webkit-playsinline="true"
                  preload={previewPreload}
                  crossOrigin="anonymous"
                  onLoadedMetadata={handlePreviewLoadedMetadata}
                  className="size-full object-cover"
                />

                {/* Glass Time Badge */}
                <div className="absolute bottom-1 px-1.5 py-0.5 rounded bg-black/85 backdrop-blur-md text-[10px] sm:text-[11px] font-mono font-semibold text-white tracking-wider border border-white/15 shadow-md">
                  {formatVideoDuration(previewTime)}
                </div>
              </div>

              {/* Bottom Arrow Pointer */}
              <div className="size-2 -mt-1 rotate-45 bg-black/90 border-r border-b border-white/25 shadow-md" />
            </div>
          )}

          {/* Progress Bar Background */}
          <div className="relative w-full h-1.5 sm:h-2 rounded-full bg-white/20 overflow-hidden backdrop-blur-sm pointer-events-none group-hover/scrubber:h-2.5 transition-all">
            {/* Buffered Progress */}
            <div
              className="absolute left-0 top-0 h-full bg-white/30 transition-all duration-200"
              style={{ width: `${bufferedPercent}%` }}
            />
            {/* Played Progress */}
            <div
              className={cn("absolute left-0 top-0 h-full bg-white", isScrubbing ? "transition-none" : "transition-[width] duration-100")}
              style={{ width: `${Math.min(Math.max(progressPercent, 0), 100)}%` }}
            />
          </div>

          {/* Scrubber Thumb Knob */}
          <div
            className={cn(
              "absolute top-1/2 -translate-y-1/2 -translate-x-1/2 size-3.5 sm:size-4 rounded-full bg-white shadow-md border-2 border-emerald-500 pointer-events-none",
              isScrubbing ? "scale-125 opacity-100 transition-none" : "scale-100 opacity-90 transition-transform duration-75 group-hover/scrubber:scale-110 sm:scale-0 sm:group-hover/scrubber:scale-100"
            )}
            style={{ left: `${Math.min(Math.max(progressPercent, 0), 100)}%` }}
          />
        </div>

        {/* Action Buttons Row */}
        <div className="flex items-center justify-between gap-2 text-white">
          {/* Left Controls: Play/Pause, Volume, Timestamps */}
          <div className="flex items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                togglePlay()
              }}
              className="p-1.5 rounded-lg text-white/90 hover:text-white hover:bg-white/15 transition-colors cursor-pointer"
              aria-label={isPlaying ? "Pause" : "Play"}
            >
              {isPlaying ? <Pause className="size-5" /> : <Play className="size-5 fill-current" />}
            </button>

            <div className="flex items-center gap-1.5 group/vol">
              <button
                type="button"
                onClick={toggleMute}
                className="p-1.5 rounded-lg text-white/90 hover:text-white hover:bg-white/15 transition-colors cursor-pointer"
                aria-label={isMuted ? "Unmute" : "Mute"}
              >
                {isMuted || volume === 0 ? (
                  <VolumeX className="size-5 text-red-400" />
                ) : (
                  <Volume2 className="size-5" />
                )}
              </button>
              {/* Desktop Volume Slider */}
              <input
                ref={volumeInputRef}
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={isMuted ? 0 : volume}
                onChange={handleVolumeChange}
                onPointerDown={handleVolumeStart}
                onPointerUp={handleVolumeEnd}
                className="hidden sm:block w-16 h-1 accent-white bg-white/30 rounded-lg cursor-pointer transition-all touch-none select-none"
                aria-label="Volume slider"
              />
            </div>

            {/* Time Display */}
            <div className="text-[11px] sm:text-xs font-medium text-white/80 tabular-nums select-none">
              <span>{formatVideoDuration(displayTime)}</span>
              <span className="mx-1 text-white/40">/</span>
              <span>{formatVideoDuration(duration)}</span>
            </div>
          </div>

          {/* Right Controls: Ambient Mode, Replay, Fullscreen */}
          <div className="flex items-center gap-1.5">
            {/* Dynamic Video Ambient Glow Toggle */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                toggleAmbient()
              }}
              className={cn(
                "min-h-10 min-w-10 sm:min-h-8 sm:min-w-8 p-2 sm:p-1.5 flex items-center justify-center rounded-lg transition-colors duration-200 cursor-pointer relative",
                ambientEnabled
                  ? "text-amber-300 hover:text-amber-200 bg-amber-400/15 border border-amber-400/30"
                  : "text-white/75 hover:text-white hover:bg-white/15"
              )}
              title={ambientEnabled ? "Disable Ambient Mode" : "Enable Ambient Mode"}
              aria-label={ambientEnabled ? "Disable Ambient Mode" : "Enable Ambient Mode"}
            >
              <Sun className="size-4.5" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={() => {
                seekVideo(0)
                const video = videoRef.current
                if (video) {
                  void video.play().then(() => setIsPlaying(true)).catch(() => {})
                }
              }}
              className="min-h-10 min-w-10 sm:min-h-8 sm:min-w-8 p-2 sm:p-1.5 flex items-center justify-center rounded-lg text-white/80 hover:text-white hover:bg-white/15 transition-colors cursor-pointer"
              title="Replay from start"
              aria-label="Replay video"
            >
              <RotateCcw className="size-4.5" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                togglePip()
              }}
              className={cn(
                "min-h-10 min-w-10 sm:min-h-8 sm:min-w-8 p-2 sm:p-1.5 flex items-center justify-center rounded-lg transition-colors cursor-pointer",
                isPipActive
                  ? "text-sky-400 bg-sky-500/20 border border-sky-400/40"
                  : "text-white/80 hover:text-white hover:bg-white/15"
              )}
              title={isPipActive ? "Exit Picture-in-Picture" : "Picture-in-Picture"}
              aria-label="Toggle Picture-in-Picture"
            >
              <PictureInPicture2 className="size-4.5" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                toggleFullscreen()
              }}
              className="min-h-10 min-w-10 sm:min-h-8 sm:min-w-8 p-2 sm:p-1.5 flex items-center justify-center rounded-lg text-white/80 hover:text-white hover:bg-white/15 transition-colors cursor-pointer"
              title={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
              aria-label="Toggle fullscreen"
            >
              {isFullscreen ? <Minimize className="size-5" aria-hidden="true" /> : <Maximize className="size-5" aria-hidden="true" />}
            </button>
          </div>
        </div>
      </div>
      </div>
    </div>
  )
})
