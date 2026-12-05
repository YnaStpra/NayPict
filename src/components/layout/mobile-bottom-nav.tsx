"use client"

import React, { useEffect, useRef, useState } from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { useTranslations } from "next-intl"
import { Images, FolderOpen, MapPin, Menu } from "lucide-react"
import { cn } from "@/lib/utils"
import { useSidebarOptional } from "@/components/ui/sidebar"
import { usePhotoStore } from "@/store/photo-store"

/**
 * Mobile Bottom Navigation Dock (One-Handed Thumb Zone)
 */
export function MobileBottomNav() {
  const t = useTranslations("layout.navigation")
  const pathname = usePathname()
  const sidebar = useSidebarOptional()
  const storeViewerOpen = usePhotoStore((state) => state.viewerOpen)

  const [isVisible, setIsVisible] = useState(true)
  const [domViewerOpen, setDomViewerOpen] = useState(false)
  const lastScrollYRef = useRef(0)

  // Track scroll direction: auto-hide on scroll down on phones
  useEffect(() => {
    if (typeof window === "undefined") return

    const handleScroll = () => {
      const currentScrollY = window.scrollY
      const delta = currentScrollY - lastScrollYRef.current

      if (currentScrollY < 32) {
        setIsVisible(true)
      } else if (delta > 8) {
        setIsVisible(false)
      } else if (delta < -8) {
        setIsVisible(true)
      }

      lastScrollYRef.current = currentScrollY
    }

    window.addEventListener("scroll", handleScroll, { passive: true })
    return () => window.removeEventListener("scroll", handleScroll)
  }, [])

  // Sync with custom viewer event instead of scanning document.body subtree
  useEffect(() => {
    if (typeof document === "undefined") return

    const syncViewer = () => {
      setDomViewerOpen(Boolean(document.querySelector("[data-yarl-viewer-open='true']")))
    }

    syncViewer()
    window.addEventListener("naypict:viewer-state", syncViewer)
    return () => window.removeEventListener("naypict:viewer-state", syncViewer)
  }, [])

  // Conceal on login page
  if (pathname === "/login") return null

  const isPhotosActive = pathname === "/photos" || pathname === "/"
  const isAlbumsActive = pathname.startsWith("/albums")
  const isMapActive = pathname.startsWith("/map")

  const handleToggleMenu = (e: React.MouseEvent) => {
    e.preventDefault()
    if (sidebar) {
      sidebar.toggleSidebar()
    }
  }

  const isViewerOpen = storeViewerOpen || domViewerOpen
  const isHidden = !isVisible || isViewerOpen || Boolean(sidebar?.openMobile)

  return (
    <nav
      aria-label="Mobile Navigation Dock"
      data-mobile-dock="true"
      aria-hidden={isHidden}
      inert={isHidden || undefined}
      className={cn(
        "fixed left-1/2 -translate-x-1/2 z-40 md:hidden",
        "transition-[transform,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform",
        isHidden
          ? "translate-y-24 opacity-0 pointer-events-none"
          : "translate-y-0 opacity-100 pointer-events-auto"
      )}
      style={{
        bottom: "max(0.75rem, env(safe-area-inset-bottom, 12px))",
      }}
    >
      <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-full bg-background/95 dark:bg-neutral-900/95 border border-border dark:border-white/10 shadow-lg">
        {/* Photos Tab */}
        <Link
          href="/photos"
          aria-label={t("photos")}
          aria-current={isPhotosActive ? "page" : undefined}
          className={cn(
            "flex flex-col items-center justify-center min-h-[44px] min-w-[60px] py-1 px-2.5 rounded-full text-[11px] font-medium transition-[background-color,color,transform] duration-150 select-none active:scale-95",
            isPhotosActive
              ? "bg-foreground/10 text-foreground font-semibold"
              : "text-muted-foreground hover:text-foreground hover:bg-muted/50"
          )}
        >
          <Images className="size-4 stroke-[1.5] mb-0.5" aria-hidden="true" />
          <span>{t("photos")}</span>
        </Link>

        {/* Albums Tab */}
        <Link
          href="/albums"
          aria-label={t("albums")}
          aria-current={isAlbumsActive ? "page" : undefined}
          className={cn(
            "flex flex-col items-center justify-center min-h-[44px] min-w-[60px] py-1 px-2.5 rounded-full text-[11px] font-medium transition-[background-color,color,transform] duration-150 select-none active:scale-95",
            isAlbumsActive
              ? "bg-foreground/10 text-foreground font-semibold"
              : "text-muted-foreground hover:text-foreground hover:bg-muted/50"
          )}
        >
          <FolderOpen className="size-4 stroke-[1.5] mb-0.5" aria-hidden="true" />
          <span>{t("albums")}</span>
        </Link>

        {/* Map Tab */}
        <Link
          href="/map"
          aria-label={t("map")}
          aria-current={isMapActive ? "page" : undefined}
          className={cn(
            "flex flex-col items-center justify-center min-h-[44px] min-w-[60px] py-1 px-2.5 rounded-full text-[11px] font-medium transition-[background-color,color,transform] duration-150 select-none active:scale-95",
            isMapActive
              ? "bg-foreground/10 text-foreground font-semibold"
              : "text-muted-foreground hover:text-foreground hover:bg-muted/50"
          )}
        >
          <MapPin className="size-4 stroke-[1.5] mb-0.5" aria-hidden="true" />
          <span>{t("map")}</span>
        </Link>

        {/* Menu Drawer Toggle */}
        <button
          type="button"
          onClick={handleToggleMenu}
          aria-label="Open Navigation Menu"
          aria-expanded={Boolean(sidebar?.openMobile)}
          className={cn(
            "flex flex-col items-center justify-center min-h-[44px] min-w-[60px] py-1 px-2.5 rounded-full text-[11px] font-medium transition-[background-color,color,transform] duration-150 select-none cursor-pointer active:scale-95",
            sidebar?.openMobile
              ? "bg-foreground/10 text-foreground font-semibold"
              : "text-muted-foreground hover:text-foreground hover:bg-muted/50"
          )}
        >
          <Menu className="size-4 stroke-[1.5] mb-0.5" aria-hidden="true" />
          <span>{t("menu")}</span>
        </button>
      </div>
    </nav>
  )
}
