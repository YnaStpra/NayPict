"use client"

import React, { useEffect } from "react"
import { ReactLenis, useLenis } from "lenis/react"

interface SmoothScrollProviderProps {
  children: React.ReactNode
}

/**
 * Controller component that synchronizes Lenis scroll state with:
 * 1. Radix Dialogs, Modals, and Drawers (body[data-scroll-locked])
 * 2. Lightbox viewers (yarl__no_scroll)
 * 3. Mobile touch behavior & accessibility settings (prefers-reduced-motion)
 */
function LenisScrollController() {
  const lenis = useLenis()

  useEffect(() => {
    if (!lenis || typeof document === "undefined") return

    // Observe body for data-scroll-locked or modal-open classes to cleanly stop/start smooth scroll
    let isLockedState = false
    const checkModalLock = () => {
      const isLocked =
        document.body.hasAttribute("data-scroll-locked") ||
        document.body.classList.contains("yarl__no_scroll") ||
        document.querySelector('[data-slot="dialog-content"]') !== null ||
        document.querySelector('[data-slot="alert-dialog-content"]') !== null

      if (isLocked !== isLockedState) {
        isLockedState = isLocked
        if (isLocked) {
          lenis.stop()
        } else {
          lenis.start()
        }
      }
    }

    checkModalLock()

    // High-performance observer: ONLY observe attributes directly on document.body (subtree: false)
    // and direct childList portal additions on body.
    // Never observe style or subtree attributes to eliminate 1,800+ unnecessary querySelector DOM scans per second during 60/120 FPS animations.
    const bodyAttrObserver = new MutationObserver(checkModalLock)
    bodyAttrObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ["data-scroll-locked", "class"],
      subtree: false,
    })

    const portalObserver = new MutationObserver(checkModalLock)
    portalObserver.observe(document.body, {
      childList: true,
      subtree: false,
    })

    return () => {
      bodyAttrObserver.disconnect()
      portalObserver.disconnect()
    }
  }, [lenis])

  return null
}

export function SmoothScrollProvider({ children }: SmoothScrollProviderProps) {
  const [prefersReducedMotion, setPrefersReducedMotion] = React.useState(false)

  useEffect(() => {
    if (typeof window === "undefined") return
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)")
    const sync = () => setPrefersReducedMotion(mq.matches)
    sync()
    mq.addEventListener("change", sync)
    return () => mq.removeEventListener("change", sync)
  }, [])

  if (prefersReducedMotion) {
    return <>{children}</>
  }

  return (
    <ReactLenis
      root
      options={{
        lerp: 0.1,
        duration: 1.1,
        smoothWheel: true,
        wheelMultiplier: 1.0,
        syncTouch: false, // Touch scroll uses native hardware compositor
        touchMultiplier: 1.0,
        autoResize: true,
        prevent: (node) => {
          if (!node || typeof (node as Element).closest !== "function") return false
          const el = node as HTMLElement

          // Allow normal inner scrolling inside elements explicitly preventing lenis,
          // dialogs, dropdowns, sidebars, or any container with active scrollable overflow
          if (
            el.hasAttribute("data-lenis-prevent") ||
            el.closest("[data-lenis-prevent]") ||
            el.closest('[data-slot="dialog-content"]') ||
            el.closest('[role="dialog"]') ||
            el.closest(".no-scrollbar")
          ) {
            return true
          }

          const scrollable = el.closest(".overflow-y-auto, .overflow-auto, [data-scrollable]")
          if (scrollable && scrollable.scrollHeight > scrollable.clientHeight) {
            return true
          }

          return false
        },
      }}
    >
      <LenisScrollController />
      {children}
    </ReactLenis>
  )
}
