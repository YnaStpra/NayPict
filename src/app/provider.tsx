/* eslint-disable react-hooks/set-state-in-effect */
"use client"

import dynamic from "next/dynamic"
import * as React from "react"
import { useEffect } from "react"
import { usePathname } from "next/navigation"
import { TooltipProvider } from "@/components/ui/tooltip"
import { Toaster } from "@/components/ui/sonner"
import { albumList } from "@/request/album"
import { storageSelect } from "@/request/storage"
import { userInfo as fetchUserInfo } from "@/request/user"
import { UserTypeEnum } from "@/server/enums/user-enum"
import { type UserInfoVo } from "@/server/entity/vo/user"
import { useIsMobile } from "@/hooks/use-mobile"
import { useAlbumStore } from "@/store/album-store"
import { usePhotoStore } from "@/store/photo-store"
import { useStorageStore } from "@/store/storage-store"
import { TOKEN_COOKIE_MAX_AGE } from "@/server/const/global"
import { useLiveCatalogSync } from "@/hooks/use-live-catalog-sync"
import { useVisitorTracker } from "@/hooks/use-visitor-tracker"
import { useUserLocation } from "@/hooks/use-user-location"
import { NetworkStatusNotifier } from "@/components/common/network-status-notifier"

const PhotoUploadDialog = dynamic(

  () => import("@/components/photo/photo-upload-dialog").then((mod) => mod.PhotoUploadDialog),
  { ssr: false }
)


const RightClickGuard = dynamic(
  () => import("@/components/guard/right-click-guard").then((mod) => mod.RightClickGuard),
  { ssr: false }
)

const KeyboardShortcutsDialog = dynamic(
  () => import("@/components/common/keyboard-shortcuts-dialog").then((mod) => mod.KeyboardShortcutsDialog),
  { ssr: false }
)

const MobilePwaBanner = dynamic(
  () => import("@/components/pwa/mobile-pwa-banner").then((mod) => mod.MobilePwaBanner),
  { ssr: false }
)

type Theme = "light" | "dark"

const THEME_COOKIE_NAME = "theme"

type ProviderProps = {
  children: React.ReactNode
  defaultTheme: Theme
  defaultSidebarOpen: boolean
  initialUserInfo: UserInfoVo | null
  title: string
}

type AppContextValue = {
  title: string
  theme: Theme
  userInfo: UserInfoVo | null
  setUserInfo: React.Dispatch<React.SetStateAction<UserInfoVo | null>>
  sidebarOpen: boolean
  setSidebarOpen: React.Dispatch<React.SetStateAction<boolean>>
  refreshAlbums: () => Promise<void>
  refreshStorages: () => Promise<void>
  setTheme: (theme: Theme) => void
  toggleTheme: () => void
}

const AppContext = React.createContext<AppContextValue | null>(null)

// Read application-level global state, For reuse by client components within the layout.
function useApp() {
  const context = React.useContext(AppContext)

  if (!context) {
    throw new Error("useApp must be used within a Provider.")
  }

  return context
}

// Host application level Provider.
function Provider({ children, defaultTheme, defaultSidebarOpen, initialUserInfo, title }: ProviderProps) {
  const [theme, setThemeState] = React.useState<Theme>(defaultTheme)
  // userInfo: Synchronously restored from initialUserInfo (SSR) or localStorage (Client) to eliminate public-view flash on refresh
  const [userInfo, setUserInfoState] = React.useState<UserInfoVo | null>(() => {
    if (initialUserInfo) return initialUserInfo
    if (typeof window !== "undefined") {
      try {
        const cached = localStorage.getItem("naypict_user")
        if (cached) {
          const parsed = JSON.parse(cached)
          if (parsed && typeof parsed === "object" && parsed.userId && parsed.type) {
            return parsed
          }
        }
      } catch {}
    }
    return null
  })

  // Synchronize user updates to localStorage so session persists across refresh on this device
  const setUserInfo = React.useCallback((infoOrFn: React.SetStateAction<UserInfoVo | null>) => {
    setUserInfoState((prev) => {
      const next = typeof infoOrFn === "function" ? infoOrFn(prev) : infoOrFn
      if (typeof window !== "undefined") {
        try {
          if (next) {
            localStorage.setItem("naypict_user", JSON.stringify(next))
          } else {
            localStorage.removeItem("naypict_user")
          }
        } catch {}
      }
      return next
    })
  }, [])

  // Listen for cross-tab login / logout events via localStorage
  useEffect(() => {
    if (typeof window === "undefined") return

    const handleStorageChange = (e: StorageEvent) => {
      if (e.key === "naypict_user") {
        if (e.newValue) {
          try {
            const parsed = JSON.parse(e.newValue)
            if (parsed?.userId) {
              setUserInfoState(parsed)
            }
          } catch {}
        } else {
          setUserInfoState(null)
        }
      }
    }

    window.addEventListener("storage", handleStorageChange)
    return () => window.removeEventListener("storage", handleStorageChange)
  }, [])

  // sidebarOpen Save the current expanded state of the sidebar, For continued reuse after page switching.
  const [sidebarOpen, setSidebarOpen] = React.useState(defaultSidebarOpen)
  const setAlbums = useAlbumStore((state) => state.setAlbums)
  const setStorages = useStorageStore((state) => state.setStorages)
  const setInfoOpen = usePhotoStore((state) => state.setInfoOpen)
  // isMobile Determine whether the current viewport is the mobile terminal.
  const isMobile = useIsMobile()
  // pathname Used to skip authentication interface requests such as albums and storage on the login page.
  const pathname = usePathname()
  const isLogin = pathname === "/login"

  // Restore client theme preference (or OS preference) on mount
  useEffect(() => {
    if (typeof window !== "undefined") {
      const savedTheme = (localStorage.getItem("theme") || (document.cookie.match(/theme=([^;]+)/) || [])[1]) as Theme | undefined
      const resolvedTheme: Theme =
        savedTheme === "light" || savedTheme === "dark"
          ? savedTheme
          : window.matchMedia("(prefers-color-scheme: light)").matches
          ? "light"
          : "dark"
      setThemeState(resolvedTheme)
      document.documentElement.classList.remove(resolvedTheme === "dark" ? "light" : "dark")
      document.documentElement.classList.add(resolvedTheme)
    }
  }, [])

  // Revalidate session with server in background on mount / refresh
  useEffect(() => {
    if (initialUserInfo) {
      setUserInfo(initialUserInfo)
      return
    }

    // Fast-path bypass for unauthenticated public visitors:
    // If no session cookie or saved user exists in browser, skip the /api/user/info network round-trip completely.
    const hasSessionIndicator =
      typeof document !== "undefined" &&
      (document.cookie.includes("naypict_session") ||
       document.cookie.includes("token") ||
       Boolean(localStorage.getItem("naypict_user")));

    if (!hasSessionIndicator) {
      setUserInfo(null)
      return
    }

    fetchUserInfo(true)
      .then((info) => {
        if (info) {
          setUserInfo(info)
        } else {
          setUserInfo(null)
        }
      })
      .catch((err) => {
        // If offline, keep local state intact
        if (typeof navigator !== "undefined" && !navigator.onLine) {
          return
        }
        // If server confirms unauthenticated (e.g. cookies cleared or expired session), reset
        if (err?.code === 401 || err?.status === 401) {
          setUserInfo(null)
        }
      })
  }, [initialUserInfo, setUserInfo])

  // BFCache (Back-Forward Cache) instantaneous restoration
  useEffect(() => {
    if (typeof window === "undefined") return

    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        // Page was restored from browser BFCache (history back/forward)
        const hasSessionIndicator =
          typeof document !== "undefined" &&
          (document.cookie.includes("naypict_session") ||
           document.cookie.includes("token") ||
           Boolean(localStorage.getItem("naypict_user")));

        if (!hasSessionIndicator) {
          setUserInfo(null)
          return
        }

        fetchUserInfo(true)
          .then((info) => {
            if (info) setUserInfo(info)
          })
          .catch(() => {})
      }
    }

    window.addEventListener("pageshow", handlePageShow)
    return () => {
      window.removeEventListener("pageshow", handlePageShow)
    }
  }, [setUserInfo])

  // Query storage configuration only when an admin is logged in and store is empty
  useEffect(() => {
    if (isLogin || userInfo?.type !== UserTypeEnum.ADMIN) {
      return
    }
    if (useStorageStore.getState().storages.length > 0) {
      return
    }

    void storageSelect().then((storages) => {
      setStorages(storages)
    })
  }, [isLogin, userInfo?.type, setStorages])

  // Query the album list only if store is currently empty
  useEffect(() => {
    if (isLogin) {
      return
    }
    if (useAlbumStore.getState().albums.length > 0) {
      return
    }

    void albumList().then((albums) => {
      setAlbums(albums)
    })
  }, [isLogin, setAlbums])

  // The mobile side collapses the photo information sidebar by default.
  useEffect(() => {
    if (isMobile) {
      setInfoOpen(false)
    }
  }, [isMobile, setInfoOpen])

  // Update theme class and cookie so preference persists across reloads.
  const setTheme = React.useCallback((nextTheme: Theme) => {
    setThemeState(nextTheme)
    document.documentElement.classList.remove(nextTheme === "dark" ? "light" : "dark")
    document.documentElement.classList.add(nextTheme)
    document.cookie = `${THEME_COOKIE_NAME}=${nextTheme}; path=/; max-age=${TOKEN_COOKIE_MAX_AGE}`
    if (typeof window !== "undefined") {
      try {
        localStorage.setItem("theme", nextTheme)
      } catch {}
    }
  }, [])

  // Switch between light and dark themes with View Transitions API when reduced motion is off.
  const toggleTheme = React.useCallback(() => {
    const nextTheme = theme === "dark" ? "light" : "dark"
    const prefersReducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    if (!prefersReducedMotion && typeof document !== "undefined" && "startViewTransition" in document) {
      (document as unknown as { startViewTransition: (callback: () => void) => void }).startViewTransition(() => {
        setTheme(nextTheme)
      })
    } else {
      setTheme(nextTheme)
    }
  }, [setTheme, theme])

  // Requery normal storage configuration and write global storage options, The login page does not send a request.
  const refreshStorages = React.useCallback(() => {
    if (isLogin) {
      return Promise.resolve()
    }

    return storageSelect().then((storages) => {
      setStorages(storages)
    })
  }, [isLogin, setStorages])

  // Query the album list again and write global album options, The login page does not send a request.
  const refreshAlbums = React.useCallback(() => {
    if (isLogin) {
      return Promise.resolve()
    }

    return albumList(undefined, true).then((albums) => {
      setAlbums(albums)
    })
  }, [isLogin, setAlbums])

  // Mount global background catalog heartbeat synchronization
  useLiveCatalogSync()

  // Automatically update global album store whenever an album is mutated across components or tabs
  useEffect(() => {
    const handleAlbumSync = () => {
      void refreshAlbums()
    }
    window.addEventListener("naypict:album-changed", handleAlbumSync)
    return () => window.removeEventListener("naypict:album-changed", handleAlbumSync)
  }, [refreshAlbums])

  const value = React.useMemo<AppContextValue>(
    () => ({
      title,
      theme,
      userInfo,
      setUserInfo,
      sidebarOpen,
      setSidebarOpen,
      refreshAlbums,
      refreshStorages,
      setTheme,
      toggleTheme,
    }),
    [title, theme, userInfo, setUserInfo, sidebarOpen, refreshAlbums, refreshStorages, setTheme, toggleTheme]
  )

  return (
    <AppContext.Provider value={value}>
      <TooltipProvider>
        {children}
        <VisitorTrackerMount />
        <RightClickGuard />
        <PhotoUploadDialog />
        <NetworkStatusNotifier />
        <KeyboardShortcutsDialog />
        <MobilePwaBanner />
        <Toaster
          position="top-center"
          richColors
          closeButton
          expand={false}
          theme={theme}
          toastOptions={{
            className: "!rounded-2xl !border !border-border !shadow-lg !font-sans !text-xs !py-3 !px-4",
            style: {
              borderRadius: "1rem",
            },
          }}
        />
      </TooltipProvider>
    </AppContext.Provider>
  )
}

// Sub-component to execute visitor telemetry and location synchronization within application context.
function VisitorTrackerMount() {
  useVisitorTracker()
  useUserLocation()
  return null
}

export { Provider, useApp }

export type { Theme }
