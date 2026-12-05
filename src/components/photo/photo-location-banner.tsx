"use client"

import { useEffect, useState } from "react"
import { Loader2, Navigation, ShieldCheck, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useUserLocation } from "@/hooks/use-user-location"
import { toast } from "sonner"
import { LocationPermissionGuideDialog } from "@/components/map/location-permission-guide-dialog"

/**
 * Shared session storage keys for location prompt dismissal across main gallery and map.
 */
const LOCATION_PROMPT_DISMISSED_KEY = "naypict_loc_prompt_dismissed"
const MAP_LOCATION_PROMPT_DISMISSED_KEY = "naypict_map_loc_prompt_dismissed"

interface PhotoLocationBannerProps {
  onLocationGranted?: () => void
}

/**
 * Prompts first-time visitors on the main photo gallery to share location for interactive features
 * while reassuring them with explicit privacy guarantees.
 */
export function PhotoLocationBanner({ onLocationGranted }: PhotoLocationBannerProps) {
  const { coords, loading, requestLocation, permissionState, unblockGuide } = useUserLocation()
  const [dismissed, setDismissed] = useState<boolean>(true)
  const [guideOpen, setGuideOpen] = useState<boolean>(false)

  // Initialize visibility on client mount after inspecting session dismissal and coords state
  useEffect(() => {
    if (typeof window === "undefined") return
    if (coords) {
      setDismissed(true)
      return
    }

    const isDismissed =
      sessionStorage.getItem(LOCATION_PROMPT_DISMISSED_KEY) === "1" ||
      sessionStorage.getItem(MAP_LOCATION_PROMPT_DISMISSED_KEY) === "1"

    if (!isDismissed && permissionState !== "denied") {
      setDismissed(false)
    }
  }, [coords, permissionState])

  // Dismiss prompt for the remainder of current browsing session
  const handleDismiss = () => {
    if (typeof window !== "undefined") {
      sessionStorage.setItem(LOCATION_PROMPT_DISMISSED_KEY, "1")
      sessionStorage.setItem(MAP_LOCATION_PROMPT_DISMISSED_KEY, "1")
    }
    setDismissed(true)
  }

  // Request location from browser Geolocation API
  const handleEnableLocation = async () => {
    const loc = await requestLocation(true)
    if (loc) {
      setDismissed(true)
      toast.success("Location enabled")
      onLocationGranted?.()
    } else {
      // If permission is denied or blocked, display step-by-step device unblock guide
      setGuideOpen(true)
    }
  }

  // Render unblock guide dialog even if banner is dismissed or hidden
  if (dismissed || coords) {
    return (
      <LocationPermissionGuideDialog
        open={guideOpen}
        onOpenChange={setGuideOpen}
        onRequestLocation={handleEnableLocation}
        guide={unblockGuide}
      />
    )
  }

  return (
    <>
      <div className="w-full px-3 sm:px-4 md:px-5 pt-1 pb-3 box-border min-w-0 animate-in fade-in slide-in-from-top-2 duration-300">
        <div className="relative overflow-hidden rounded-2xl border border-border/80 bg-card p-4 sm:p-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3.5 min-w-0 flex-1">
              <div className="size-10 rounded-xl bg-muted border border-border/60 text-foreground flex items-center justify-center shrink-0 mt-0.5">
                <Navigation className="size-4.5 stroke-[1.5]" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 mb-1 flex-wrap">
                  <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-muted text-muted-foreground border border-border/60">
                    Location explorer
                  </span>
                  <span className="text-[11px] text-muted-foreground font-medium flex items-center gap-1">
                    <ShieldCheck className="size-3.5 stroke-[1.5] text-emerald-700 dark:text-emerald-400" aria-hidden="true" /> Device-only privacy
                  </span>
                </div>
                <h3 className="text-sm sm:text-base font-medium text-foreground tracking-tight">
                  Discover photos taken near your current location
                </h3>
                <p className="text-xs text-muted-foreground leading-relaxed mt-1 max-w-2xl">
                  Location coordinates stay on your device to calculate distance to nearby shoots and are never shared externally.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
              <Button
                type="button"
                onClick={handleEnableLocation}
                disabled={loading}
                className="min-h-11 sm:min-h-9 h-auto px-4 text-xs font-medium rounded-lg cursor-pointer"
              >
                {loading ? (
                  <>
                    <Loader2 className="size-3.5 animate-spin mr-1.5" aria-hidden="true" />
                    <span>Locating...</span>
                  </>
                ) : (
                  <>
                    <Navigation className="size-3.5 fill-current mr-1.5" aria-hidden="true" />
                    <span>Enable Location</span>
                  </>
                )}
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={handleDismiss}
                className="min-h-11 sm:min-h-9 h-auto px-3 text-xs text-muted-foreground hover:text-foreground rounded-xl cursor-pointer"
              >
                Maybe Later
              </Button>
              <button
                type="button"
                onClick={handleDismiss}
                className="text-muted-foreground hover:text-foreground size-11 sm:size-8 flex items-center justify-center rounded-xl hover:bg-foreground/5 transition-colors cursor-pointer"
                title="Dismiss notification"
                aria-label="Dismiss notification"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </div>
      <LocationPermissionGuideDialog
        open={guideOpen}
        onOpenChange={setGuideOpen}
        onRequestLocation={handleEnableLocation}
        guide={unblockGuide}
      />
    </>
  )
}
