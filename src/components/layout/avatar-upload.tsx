"use client"

import { useState } from "react"
import Cropper, { type Area, type Point } from "react-easy-crop"
import "react-easy-crop/react-easy-crop.css"
import { toast } from "sonner"

import { Dialog } from "@/components/common/dialog"
import { Label } from "@/components/ui/label"
import { Slider } from "@/components/ui/slider"
import { userSetAvatar } from "@/request/user"
import { useTranslations } from "next-intl"

interface AvatarUploadProps {
  open: boolean
  image: string
  onOpenChange: (open: boolean) => void
  onAvatarChange: (avatarKey: string) => void
}

// Load images, for canvas Generate avatar based on cropped area.
function loadImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image()

    image.crossOrigin = "anonymous"
    image.onload = () => resolve(image)
    image.onerror = reject
    image.src = src
  })
}

// Generate a fixed-size avatar based on the cropped area.
async function getCroppedAvatar(src: string, crop: Area) {
  const image = await loadImage(src)
  const canvas = document.createElement("canvas")
  const context = canvas.getContext("2d")
  // Physical Retina Canvas Sharpness: scale avatar dimensions according to devicePixelRatio
  const dpr = typeof window !== "undefined" ? Math.max(1, Math.min(window.devicePixelRatio || 1, 3)) : 1
  const size = Math.round(128 * dpr)

  if (!context || !crop.width || !crop.height) {
    return ""
  }

  canvas.width = size
  canvas.height = size
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = "high"
  context.drawImage(
    image,
    crop.x,
    crop.y,
    crop.width,
    crop.height,
    0,
    0,
    size,
    size
  )

  return canvas.toDataURL("image/webp", 0.92)
}

// Render avatar upload and crop pop-up frame.
export function AvatarUpload({ open, image, onOpenChange, onAvatarChange }: AvatarUploadProps) {
  const t = useTranslations("layout.avatar")

  const [crop, setCrop] = useState<Point>({ x: 0, y: 0 })
  const [zoom, setZoom] = useState(1)
  const [croppedAreaPixels, setCroppedAreaPixels] = useState<Area | null>(null)
  const [saving, setSaving] = useState(false)

  // Save current cropping area, generate avatar when click to save.
  function completeCrop(_: Area, nextAreaPixels: Area) {
    setCroppedAreaPixels(nextAreaPixels)
  }

  // Save the cropped avatar and wait for upload before closing.
  async function saveAvatar() {
    if (!croppedAreaPixels || saving) {
      if (!croppedAreaPixels) onOpenChange(false)
      return
    }

    setSaving(true)
    try {
      const nextAvatar = await getCroppedAvatar(image, croppedAreaPixels)
      if (!nextAvatar) {
        toast.error("Unable to crop image. Please try another file.")
        return
      }
      const avatarKey = await userSetAvatar({ avatar: nextAvatar })
      onAvatarChange(avatarKey)
      onOpenChange(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save profile picture")
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("title")}
      showCloseButton={false}
      contentClassName="sm:max-w-md"
      loading={saving}
      onConfirm={saveAvatar}
    >
      <div className="flex flex-col gap-4">
        <div className="relative h-[min(360px,45dvh)] w-full overflow-hidden rounded-lg bg-muted">
          <Cropper
            image={open ? image : undefined}
            crop={crop}
            zoom={zoom}
            aspect={1}
            cropShape="rect"
            showGrid
            objectFit="contain"
            onCropChange={setCrop}
            onZoomChange={setZoom}
            onCropComplete={completeCrop}
            classes={{
              cropAreaClassName: "rounded-lg",
            }}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="avatar-zoom-slider" className="text-xs text-muted-foreground">
            {t("zoomLabel")}
          </Label>
          <Slider
            id="avatar-zoom-slider"
            min={1}
            max={3}
            step={0.01}
            value={[zoom]}
            onValueChange={(value) => setZoom(value[0] ?? 1)}
          />
        </div>
      </div>
    </Dialog>
  )
}
