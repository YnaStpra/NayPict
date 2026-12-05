"use client"

import React, { useEffect, useState } from "react"
import { Download, Smartphone, X } from "lucide-react"
import { usePwaInstall } from "@/hooks/use-pwa-install"
import { PwaIosDialog } from "@/components/pwa/pwa-ios-dialog"
import { useSidebarOptional } from "@/components/ui/sidebar"
import { NaypictLogo } from "@/components/icons/naypict-logo"
import { Button } from "@/components/ui/button"
import { usePhotoStore } from "@/store/photo-store"

const DISMISS_KEY = "naypict_pwa_banner_dismissed_until"
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000

/**
 * Mobile PWA Install Banner & iOS Safari A2HS Guide
 */
export function MobilePwaBanner() {
  const { canInstall, isInstalled, isIos, isIosGuideOpen, setIsIosGuideOpen, promptInstall } = usePwaInstall()
  const sidebar = useSidebarOptional()
  const storeViewerOpen = usePhotoStore((state) => state.viewerOpen)

  const [isDismissed, setIsDismissed] = useState(true)
  const [isDelayedReady, setIsDelayedReady] = useState(false)
  const [domViewerOpen, setDomViewerOpen] = useState(false)

  // Check dismissal cooldown in localStorage
  useEffect(() => {
    if (typeof window === "undefined") return

    try {
      const dismissedUntil = localStorage.getItem(DISMISS_KEY)
      if (dismissedUntil && Date.now() < parseInt(dismissedUntil, 10)) {
        setIsDismissed(true)
      } else {
        setIsDismissed(false)
      }
    } catch {
      setIsDismissed(false)
    }

    const timer = setTimeout(() => {
      setIsDelayedReady(true)
    }, 2500)

    return () => clearTimeout(timer)
  }, [])

  // Sync viewer status via custom event instead of scanning document.body subtree
  useEffect(() => {
    if (typeof document === "undefined") return

    const syncViewer = () => {
      setDomViewerOpen(Boolean(document.querySelector("[data-yarl-viewer-open='true']")))
    }

    syncViewer()
    window.addEventListener("naypict:viewer-state", syncViewer)
    return () => window.removeEventListener("naypict:viewer-state", syncViewer)
  }, [])

  const handleDismiss = (e: React.MouseEvent) => {
    e.stopPropagation()
    setIsDismissed(true)
    try {
      localStorage.setItem(DISMISS_KEY, (Date.now() + SEVEN_DAYS_MS).toString())
    } catch {}
  }

  const handleInstallClick = () => {
    void promptInstall()
  }

  const isViewerOpen = storeViewerOpen || domViewerOpen
  const shouldShow =
    canInstall &&
    !isInstalled &&
    !isDismissed &&
    isDelayedReady &&
    !isViewerOpen &&
    !Boolean(sidebar?.openMobile)

  return (
    <>
      {shouldShow && (
        <aside
          role="region"
          aria-label="Install NayPict Web Application"
          className="fixed left-3 right-3 sm:left-auto sm:right-4 z-40 md:hidden max-w-sm sm:max-w-md mx-auto pointer-events-auto animate-in fade-in slide-in-from-bottom-4 duration-200"
          style={{
            bottom: "max(5.25rem, calc(env(safe-area-inset-bottom, 12px) + 4.5rem))",
          }}
        >
          <div
            data-dark-surface="true"
            className="flex items-center justify-between gap-2.5 p-3 rounded-2xl bg-neutral-900/95 border border-white/15 shadow-lg text-white"
          >
            {/* NayPict App Icon */}
            <div className="relative flex size-10 shrink-0 items-center justify-center rounded-xl bg-neutral-800 border border-white/15">
              <NaypictLogo className="size-5 text-white" />
            </div>

            {/* Title & Subtitle */}
            <div className="flex flex-col min-w-0 flex-1">
              <span className="text-xs font-medium tracking-tight text-white truncate">
                NayPict
              </span>
              <p className="text-[11px] text-neutral-300 leading-tight truncate">
                {isIos ? "Add to Home Screen for full screen" : "Install for offline access and full screen"}
              </p>
            </div>

            {/* Action Buttons */}
            <div className="flex items-center gap-2 shrink-0">
              <Button
                type="button"
                size="sm"
                onClick={handleInstallClick}
                className="min-h-11 md:min-h-8 px-3 text-xs font-semibold rounded-xl bg-amber-600 hover:bg-amber-500 text-white active:scale-95 transition-all cursor-pointer flex items-center gap-1.5"
              >
                {isIos ? (
                  <Smartphone className="size-3.5" aria-hidden="true" />
                ) : (
                  <Download className="size-3.5" aria-hidden="true" />
                )}
                <span>Install</span>
              </Button>

              <button
                type="button"
                onClick={handleDismiss}
                aria-label="Dismiss install banner"
                className="flex size-11 md:size-8 items-center justify-center rounded-lg text-neutral-300 hover:text-white hover:bg-white/10 active:scale-90 transition-all cursor-pointer"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </aside>
      )}

      {/* Render iOS Guide Dialog when triggered on iOS */}
      <PwaIosDialog open={isIosGuideOpen} onOpenChange={setIsIosGuideOpen} />
    </>
  )
}
