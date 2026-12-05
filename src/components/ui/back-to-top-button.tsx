"use client"

import { useEffect, useRef } from "react"
import { ArrowUp } from "lucide-react"
import { useTranslations } from "next-intl"
import { usePhotoStore } from "@/store/photo-store"

/**
 * Floating Back-to-Top capsule synchronized with lightbox viewer visibility and scroll direction.
 */
export function BackToTopButton() {
  const t = useTranslations("photos.bottom")
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const progressTextRef = useRef<HTMLSpanElement | null>(null)
  const isVisibleRef = useRef(false)
  const lastScrollYRef = useRef(0)
  const isScrollingUpRef = useRef(true)
  const isViewerOpenRef = useRef(false)
  const hideTimerRef = useRef<NodeJS.Timeout | null>(null)

  useEffect(() => {
    const syncViewerOpen = () => {
      const open =
        usePhotoStore.getState().viewerOpen ||
        Boolean(document.querySelector("[data-yarl-viewer-open='true']"))
      isViewerOpenRef.current = open
      if (open && isVisibleRef.current) {
        isVisibleRef.current = false
        if (buttonRef.current) {
          buttonRef.current.style.opacity = "0"
          buttonRef.current.style.pointerEvents = "none"
          buttonRef.current.style.transform = "translate3d(0, 5rem, 0) scale(0.85)"
          buttonRef.current.style.visibility = "hidden"
        }
      }
    }

    syncViewerOpen()
    const unsubscribeViewer = usePhotoStore.subscribe(syncViewerOpen)
    window.addEventListener("naypict:viewer-state", syncViewerOpen)

    const updateProgress = () => {
      const scrollY = window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0
      const totalHeight = (document.documentElement.scrollHeight || document.body.scrollHeight) - window.innerHeight
      const progress = totalHeight > 0 ? Math.min(100, Math.max(0, Math.round((scrollY / totalHeight) * 100))) : 0

      if (progressTextRef.current) {
        progressTextRef.current.textContent = `${progress}%`
      }

      const isMobile = window.innerWidth < 768
      const delta = scrollY - lastScrollYRef.current

      if (isMobile) {
        if (delta > 6) {
          isScrollingUpRef.current = false
        } else if (delta < -6) {
          isScrollingUpRef.current = true
        }
      } else {
        isScrollingUpRef.current = true
      }

      lastScrollYRef.current = scrollY

      const pastThreshold = scrollY > 300
      const shouldBeVisible =
        pastThreshold &&
        !isViewerOpenRef.current &&
        (!isMobile || isScrollingUpRef.current)

      if (shouldBeVisible !== isVisibleRef.current) {
        isVisibleRef.current = shouldBeVisible
        if (buttonRef.current) {
          if (hideTimerRef.current) clearTimeout(hideTimerRef.current)

          if (shouldBeVisible) {
            buttonRef.current.style.visibility = "visible"
            buttonRef.current.style.opacity = "1"
            buttonRef.current.style.pointerEvents = "auto"
            buttonRef.current.style.transform = "translate3d(0, 0, 0) scale(1)"
          } else {
            buttonRef.current.style.opacity = "0"
            buttonRef.current.style.pointerEvents = "none"
            buttonRef.current.style.transform = isMobile
              ? "translate3d(0, 5rem, 0) scale(0.85)"
              : "translate3d(0, 2rem, 0) scale(0.85)"

            hideTimerRef.current = setTimeout(() => {
              if (!isVisibleRef.current && buttonRef.current) {
                buttonRef.current.style.visibility = "hidden"
              }
            }, 360)
          }
        }
      }
    }

    window.addEventListener("scroll", updateProgress, { passive: true })
    window.addEventListener("touchmove", updateProgress, { passive: true })
    window.addEventListener("resize", updateProgress, { passive: true })
    updateProgress()

    return () => {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current)
      unsubscribeViewer()
      window.removeEventListener("naypict:viewer-state", syncViewerOpen)
      window.removeEventListener("scroll", updateProgress)
      window.removeEventListener("touchmove", updateProgress)
      window.removeEventListener("resize", updateProgress)
    }
  }, [])

  const scrollToTop = () => {
    const prefersReducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    window.scrollTo({
      top: 0,
      behavior: prefersReducedMotion ? "auto" : "smooth",
    })
  }

  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={scrollToTop}
      style={{
        opacity: 0,
        visibility: "hidden",
        pointerEvents: "none",
        transform: "translate3d(0, 5rem, 0) scale(0.85)",
        transition:
          "opacity 0.36s cubic-bezier(0.22, 1, 0.36, 1), transform 0.36s cubic-bezier(0.22, 1, 0.36, 1)",
      }}
      className="fixed max-md:bottom-[max(4.75rem,calc(env(safe-area-inset-bottom,0px)+4rem))] md:bottom-[max(1.5rem,calc(env(safe-area-inset-bottom,0px)+0.75rem))] right-[max(1.25rem,calc(env(safe-area-inset-right,0px)+0.75rem))] z-35 flex min-h-11 items-center gap-2 pl-3 pr-2 py-1.5 rounded-full bg-card/95 border border-border shadow-md text-foreground hover:scale-105 active:scale-95 cursor-pointer select-none group will-change-transform"
      aria-label={t("backToTop")}
    >
      <span
        ref={progressTextRef}
        className="text-xs font-bold text-muted-foreground group-hover:text-foreground transition-colors tabular-nums min-w-[28px] text-right"
      >
        0%
      </span>
      <div className="flex size-8 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-xs group-hover:bg-primary/90 transition-all">
        <ArrowUp className="size-4 transition-transform group-hover:-translate-y-0.5" aria-hidden="true" />
      </div>
    </button>
  )
}
