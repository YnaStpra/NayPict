"use client"

import { useMemo, useState } from "react"
import { Film, Image as ImageIcon } from "lucide-react"
import { getPhotoThumbHashUrl, getThumbHashUrl } from "@/lib/thumb-hash"
import { getRotatedMediaWrapperProps } from "@/lib/media-orientation"
import { toProxyMediaUrl } from "@/lib/url"
import { cn } from "@/lib/utils"

interface MediaThumbnailProps {
  src?: string | null
  previewSrc?: string | null
  videoSrc?: string | null
  thumbHash?: string | null
  alt?: string
  type?: string | null
  typeDesc?: string | null
  rotation?: number | null
  photo?: object | null
  className?: string
  imgClassName?: string
  showVideoBadge?: "compact" | "label" | false
}

/**
 * Shared thumbnail renderer for admin tables and insights cards with thumbHash
 * backdrop, CDN->proxy/preview fallback cascade, and video poster frame fallback.
 */
export function MediaThumbnail({
  src,
  previewSrc,
  videoSrc,
  thumbHash,
  alt = "",
  type,
  typeDesc,
  rotation,
  photo,
  className,
  imgClassName,
  showVideoBadge = "compact",
}: MediaThumbnailProps) {
  const isVideo = Boolean(
    type?.startsWith("video/") || /\.(mp4|webm|mov|m4v|mkv)$/i.test(alt || typeDesc || "")
  )

  const rotationWrapper = useMemo(
    () => (isVideo && rotation ? getRotatedMediaWrapperProps(rotation) : { deg: 0 as const }),
    [isVideo, rotation]
  )

  const initialSrc = src || previewSrc || ""
  const sourceKey = `${src ?? ""}|${previewSrc ?? ""}`
  const [trackedKey, setTrackedKey] = useState(sourceKey)
  const [imgSrc, setImgSrc] = useState(initialSrc)
  const [hasError, setHasError] = useState(false)

  if (trackedKey !== sourceKey) {
    setTrackedKey(sourceKey)
    setImgSrc(initialSrc)
    setHasError(false)
  }

  const thumbHashUrl = useMemo(() => {
    if (!thumbHash || thumbHash.startsWith("00080204") || thumbHash.startsWith("00080205")) {
      return undefined
    }
    return photo ? getPhotoThumbHashUrl(photo, thumbHash) : getThumbHashUrl(thumbHash)
  }, [photo, thumbHash])

  const resolvedVideoSrc = videoSrc
    ? videoSrc.startsWith("http")
      ? videoSrc
      : toProxyMediaUrl(videoSrc)
    : undefined
  const videoPosterSrc = resolvedVideoSrc
    ? resolvedVideoSrc.includes("#")
      ? resolvedVideoSrc
      : `${resolvedVideoSrc}#t=0.5`
    : undefined

  const handleImgError = () => {
    if (imgSrc && !imgSrc.startsWith("/media/") && src) {
      const proxy = toProxyMediaUrl(src)
      if (proxy && proxy !== imgSrc) {
        setImgSrc(proxy)
        return
      }
    }
    if (previewSrc && imgSrc !== previewSrc && imgSrc !== toProxyMediaUrl(previewSrc)) {
      setImgSrc(previewSrc)
      return
    }
    setHasError(true)
  }

  return (
    <div
      className={cn("relative overflow-hidden bg-neutral-950 shrink-0", className)}
      style={{
        backgroundImage: thumbHashUrl ? `url("${thumbHashUrl}")` : undefined,
        backgroundSize: "cover",
        backgroundPosition: "center",
        ...rotationWrapper.parentStyle,
      }}
    >
      <div className="relative size-full" style={rotationWrapper.innerStyle}>
        {thumbHashUrl && (
          <img
            src={thumbHashUrl}
            alt=""
            className="absolute inset-0 size-full object-cover blur-xs scale-110 pointer-events-none"
            aria-hidden
          />
        )}

        {!hasError && imgSrc ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={imgSrc}
            alt={alt}
            loading="lazy"
            decoding="async"
            onError={handleImgError}
            className={cn("absolute inset-0 size-full object-cover", imgClassName)}
          />
        ) : isVideo && videoPosterSrc ? (
          <video
            src={videoPosterSrc}
            preload="metadata"
            muted
            playsInline
            onLoadedMetadata={(e) => {
              const v = e.currentTarget
              if (v.currentTime === 0 && (v.duration > 0.5 || isNaN(v.duration))) {
                try {
                  v.currentTime = 0.5
                } catch {}
              }
            }}
            className={cn(
              "absolute inset-0 size-full object-cover pointer-events-none bg-neutral-950",
              imgClassName
            )}
          />
        ) : (
          <div className="size-full flex items-center justify-center bg-muted text-muted-foreground">
            {isVideo ? (
              <Film className="size-5 opacity-40 text-rose-400" />
            ) : (
              <ImageIcon className="size-5 opacity-40" />
            )}
          </div>
        )}
      </div>

      {isVideo && showVideoBadge === "label" && (
        <div className="absolute bottom-1 right-1 px-1 py-0.5 rounded bg-black/80 text-[9px] font-medium tabular-nums text-white flex items-center gap-0.5 pointer-events-none z-10 shadow-xs">
          <Film className="size-2.5 text-rose-400" />
          <span>{typeDesc || "VIDEO"}</span>
        </div>
      )}

      {isVideo && showVideoBadge === "compact" && (
        <div className="absolute bottom-0.5 right-0.5 px-0.5 rounded bg-black/80 text-[8px] text-white flex items-center pointer-events-none z-10">
          <Film className="size-2 text-rose-400" />
        </div>
      )}
    </div>
  )
}
