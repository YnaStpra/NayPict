"use client"

import React, { useMemo } from "react"
import { Camera } from "lucide-react"
import { getPhotoAnalogExif, type PhotoAnalogExif } from "@/lib/viewer-field"
import { cn } from "@/lib/utils"

interface AnalogFilmStripProps {
  exif?: string | null
  parsedExif?: PhotoAnalogExif
  className?: string
  onClick?: () => void
}

/**
 * Identify camera brand accent & vintage film stock brand aesthetic
 */
function getCameraAesthetics(camera: string | null, make: string | null) {
  const text = `${make || ""} ${camera || ""}`.toLowerCase()

  if (text.includes("leica")) {
    return {
      brandTag: "LEICA M SYSTEM",
      brandColor: "text-red-400 border-red-500/40 bg-red-500/10",
      accentDot: "bg-red-500 shadow-[0_0_8px_rgba(239,68,68,0.6)]",
      filmStock: "LEICA SUMMILUX 35mm",
    }
  }
  if (text.includes("fuji")) {
    return {
      brandTag: "FUJIFILM",
      brandColor: "text-emerald-400 border-emerald-500/40 bg-emerald-500/10",
      accentDot: "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.6)]",
      filmStock: "FUJICHROME PROVIA 100F",
    }
  }
  if (text.includes("sony")) {
    return {
      brandTag: "SONY α",
      brandColor: "text-orange-400 border-orange-500/40 bg-orange-500/10",
      accentDot: "bg-orange-500 shadow-[0_0_8px_rgba(249,115,22,0.6)]",
      filmStock: "SONY G MASTER 35mm",
    }
  }
  if (text.includes("canon")) {
    return {
      brandTag: "CANON EOS",
      brandColor: "text-rose-400 border-rose-500/40 bg-rose-500/10",
      accentDot: "bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.6)]",
      filmStock: "CANON L-SERIES 35mm",
    }
  }
  if (text.includes("nikon")) {
    return {
      brandTag: "NIKON Z",
      brandColor: "text-yellow-400 border-yellow-500/40 bg-yellow-500/10",
      accentDot: "bg-yellow-400 shadow-[0_0_8px_rgba(250,204,21,0.6)]",
      filmStock: "NIKON NIKKOR 35mm",
    }
  }
  if (text.includes("apple") || text.includes("iphone")) {
    return {
      brandTag: "SHOT ON IPHONE",
      brandColor: "text-sky-300 border-sky-400/40 bg-sky-500/10",
      accentDot: "bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.6)]",
      filmStock: "PRO COMPUTATIONAL RAW",
    }
  }
  if (text.includes("hasselblad")) {
    return {
      brandTag: "HASSELBLAD",
      brandColor: "text-amber-200 border-amber-300/40 bg-amber-400/10",
      accentDot: "bg-amber-300 shadow-[0_0_8px_rgba(252,211,77,0.6)]",
      filmStock: "MEDIUM FORMAT 6x6",
    }
  }

  // Classic analog Kodak amber default
  return {
    brandTag: "ANALOG 35MM",
    brandColor: "text-amber-400 border-amber-500/40 bg-amber-500/10",
    accentDot: "bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.6)]",
    filmStock: "KODAK PORTRA 400",
  }
}

/**
 * Compact Film Strip HUD Badge for Photo Viewer Overlay (Bottom-left or toolbar)
 */
export function AnalogFilmStripCompact({
  exif,
  parsedExif: inputParsed,
  className,
  onClick,
}: AnalogFilmStripProps) {
  const data = useMemo(() => {
    return inputParsed ?? getPhotoAnalogExif(exif)
  }, [exif, inputParsed])

  if (!data.hasExif) return null

  const aesthetics = getCameraAesthetics(data.camera, data.cameraMake)

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation()
        onClick?.()
      }}
      className={cn(
        "group relative flex items-center gap-2 rounded-full border border-white/20 bg-black/75 px-3 py-1 text-xs font-mono text-white backdrop-blur-xl shadow-xl transition-all duration-200 hover:scale-[1.02] hover:bg-black/90 hover:border-amber-400/50 cursor-pointer pointer-events-auto",
        className
      )}
      title="Click to view camera & photo details"
    >
      <span className={cn("size-2 rounded-full shrink-0", aesthetics.accentDot)} />

      {/* Camera Name or Brand */}
      <span className="font-bold text-white/90 tracking-tight truncate max-w-[140px] sm:max-w-[200px]">
        {data.camera || aesthetics.brandTag}
      </span>

      {/* Exposure specs separator */}
      {data.hasShootingParams && (
        <>
          <span className="text-white/30 select-none">•</span>
          <div className="flex items-center gap-1.5 text-[11px] text-white/80">
            {data.focalLength && (
              <span className="text-sky-300 font-semibold">{data.focalLength}</span>
            )}
            {data.aperture && (
              <span className="text-emerald-300 font-semibold italic">
                {data.aperture.startsWith("f/") ? data.aperture.replace("f/", "ƒ/") : `ƒ/${data.aperture}`}
              </span>
            )}
            {data.shutter && (
              <span className="text-amber-300 font-semibold">{data.shutter}</span>
            )}
            {data.iso && (
              <span className="text-rose-300 font-semibold">ISO {data.iso}</span>
            )}
          </div>
        </>
      )}

      <Camera className="size-3 text-amber-400/80 ml-0.5 shrink-0" aria-hidden="true" />
    </button>
  )
}
