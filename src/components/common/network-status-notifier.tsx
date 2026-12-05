"use client"

import { useEffect } from "react"
import { notifyConnectionLost, notifyConnectionRestored, getIsOffline } from "@/lib/network-status"

/**
 * Global background listener that monitors browser online/offline transitions
 * and window focus/visibility events to dismiss connection lost warnings on recovery.
 */
export function NetworkStatusNotifier() {
  useEffect(() => {
    if (typeof window === "undefined") return

    if (!navigator.onLine) {
      notifyConnectionLost()
    }

    const handleOnline = () => {
      notifyConnectionRestored()
    }

    const handleOffline = () => {
      notifyConnectionLost()
    }

    const checkConnectivity = () => {
      if (navigator.onLine && getIsOffline()) {
        notifyConnectionRestored()
      }
    }

    window.addEventListener("online", handleOnline)
    window.addEventListener("offline", handleOffline)
    window.addEventListener("focus", checkConnectivity)
    document.addEventListener("visibilitychange", checkConnectivity)

    return () => {
      window.removeEventListener("online", handleOnline)
      window.removeEventListener("offline", handleOffline)
      window.removeEventListener("focus", checkConnectivity)
      document.removeEventListener("visibilitychange", checkConnectivity)
    }
  }, [])

  return null
}
