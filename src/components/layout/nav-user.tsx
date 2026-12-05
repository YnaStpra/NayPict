"use client"

import Link from "next/link"
import { useEffect, useRef, useState, type ChangeEvent } from "react"
import dynamic from "next/dynamic"
import { useRouter } from "next/navigation"
import { toast } from "sonner"

import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@/components/ui/avatar"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar"
import { ThemeSwitcher } from "@/components/layout/theme-switcher"
import { EcoModeSwitcher } from "@/components/layout/eco-mode-switcher"
import { ChevronsUpDownIcon, UserRound, Key, LogOutIcon, LogIn, Keyboard } from "lucide-react"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { logout } from "@/request/login"
import { useApp } from "@/app/provider"
import { useShortcutsStore } from "@/store/shortcuts-store"
import { useTranslations } from "next-intl"
import { PwaInstallButton, PwaInstallMenuItem } from "@/components/pwa/pwa-install-button"

const AvatarUpload = dynamic(
  () => import("@/components/layout/avatar-upload").then((mod) => mod.AvatarUpload),
  { ssr: false }
)
const UpdatePassword = dynamic(
  () => import("@/components/layout/update-password").then((mod) => mod.UpdatePassword),
  { ssr: false }
)

// Get avatar placeholder text, Get the first character of username.
function getAvatarFallback(name: string) {
  return Array.from(name.trim()).slice(0, 1).join("").toUpperCase()
}

// Render current user menu.
export function NavUser({
  user,
}: {
  user: {
    name: string
    avatar: string
  }
}) {
  const t = useTranslations("layout.userMenu")
  const { isMobile, state } = useSidebar()
  const isCollapsed = state === "collapsed" && !isMobile
  const router = useRouter()
  const { userInfo, setUserInfo } = useApp()

  // fileInputRef Used to select the avatar picture first, Open the cropping pop-up again.
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  // objectUrlRef Save the current address of the image to be cropped, Easy to free up memory.
  const objectUrlRef = useRef<string | null>(null)
  // image Save the image address currently passed to the avatar cropping pop-up frame.
  const [image, setImage] = useState("")
  // avatarOpen Control the opening status of the avatar upload pop-up box.
  const [avatarOpen, setAvatarOpen] = useState(false)
  // passwordOpen Control the opening status of the password change popup box.
  const [passwordOpen, setPasswordOpen] = useState(false)
  const openShortcuts = useShortcutsStore((s) => s.openShortcuts)

  useEffect(() => {
    return () => {
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current)
      }
    }
  }, [])

  if (!userInfo) {
    if (isCollapsed) {
      return (
        <TooltipProvider>
          <div className="flex flex-col items-center gap-2 py-1">
            <ThemeSwitcher iconOnly />
            <EcoModeSwitcher iconOnly />
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={openShortcuts}
                  className="flex size-11 md:size-8 items-center justify-center rounded-lg text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground transition-colors cursor-pointer"
                  aria-label={t("shortcuts")}
                >
                  <Keyboard className="size-4 text-muted-foreground" aria-hidden="true" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="right">{t("shortcuts")} (?)</TooltipContent>
            </Tooltip>
            <PwaInstallButton iconOnly />
            <Tooltip>
              <TooltipTrigger asChild>
                <Link
                  href="/login"
                  className="flex size-11 md:size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 transition-colors shadow-2xs cursor-pointer"
                  aria-label={t("adminLogin")}
                >
                  <LogIn className="size-4" aria-hidden="true" />
                </Link>
              </TooltipTrigger>
              <TooltipContent side="right">{t("adminLogin")}</TooltipContent>
            </Tooltip>
          </div>
        </TooltipProvider>
      )
    }

    return (
      <div className="flex flex-col gap-2 p-2 rounded-xl bg-sidebar-accent/50 border border-sidebar-border/60 text-xs">
        <ThemeSwitcher />
        <EcoModeSwitcher />
        <button
          type="button"
          onClick={openShortcuts}
          className="flex items-center justify-between w-full min-h-11 md:min-h-8 py-1.5 px-2.5 rounded-lg bg-background/60 hover:bg-background text-muted-foreground hover:text-foreground transition-colors border border-border/50 cursor-pointer"
        >
          <span className="flex items-center gap-1.5">
            <Keyboard className="size-3.5" aria-hidden="true" />
            <span>{t("shortcuts")}</span>
          </span>
          <kbd className="text-[10px] font-mono px-1 py-0.5 rounded bg-muted border border-border">?</kbd>
        </button>
        <PwaInstallButton />
        <Link
          href="/login"
          className="flex items-center justify-center gap-1.5 w-full min-h-11 md:min-h-9 py-1.5 px-3 rounded-lg bg-primary text-primary-foreground font-medium hover:bg-primary/90 transition-colors shadow-2xs cursor-pointer"
        >
          <LogIn className="size-3.5" aria-hidden="true" />
          <span>{t("adminLogin")}</span>
        </Link>
      </div>
    )
  }

  const fallback = getAvatarFallback(user.name)

  // Log out and jump back to login page.
  function logoutUser() {
    logout()
      .then(() => {
        router.replace("/login")
        setUserInfo(null)
      })
      .catch((err) => {
        console.error("Failed to sign out:", err)
        toast.error(t("signOutFailed"))
      })
  }

  // Open the avatar picture selector.
  function openAvatarUpload() {
    fileInputRef.current?.click()
  }

  // After selecting the avatar picture, open the cropping pop-up box.
  function changeAvatarFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ""

    if (!file) {
      return
    }

    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current)
    }

    objectUrlRef.current = URL.createObjectURL(file)
    setImage(objectUrlRef.current)
    setAvatarOpen(true)
  }

  // Save avatar key update to global user state.
  function updateAvatar(avatarKey: string) {
    setUserInfo((prev) => prev ? { ...prev, avatar: avatarKey } : prev)
  }

  // Open the change password pop-up box.
  function openUpdatePassword() {
    setPasswordOpen(true)
  }

  return (
    <>
      <SidebarMenu>
        <SidebarMenuItem>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <SidebarMenuButton
                size="lg"
                className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
              >
                <Avatar className="h-8 w-8 rounded-lg after:rounded-lg">
                  {user.avatar ? (
                    <AvatarImage className="rounded-lg" src={user.avatar} alt={user.name} />
                  ) : null}
                  <AvatarFallback className="rounded-lg">{fallback}</AvatarFallback>
                </Avatar>
                <div className="grid flex-1 text-left text-sm leading-tight">
                  <span className="truncate font-medium">{user.name}</span>
                </div>
                <ChevronsUpDownIcon className="ml-auto size-4" aria-hidden="true" />
              </SidebarMenuButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg"
              side={isMobile ? "bottom" : "right"}
              align="end"
              sideOffset={4}
            >
              <DropdownMenuLabel className="p-0 font-normal">
                <div className="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
                  <Avatar className="h-8 w-8 rounded-lg after:rounded-lg">
                    {user.avatar ? (
                      <AvatarImage className="rounded-lg" src={user.avatar} alt={user.name} />
                    ) : null}
                    <AvatarFallback className="rounded-lg">{fallback}</AvatarFallback>
                  </Avatar>
                  <div className="grid flex-1 text-left text-sm leading-tight">
                    <span className="truncate font-medium">{user.name}</span>
                  </div>
                </div>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild onSelect={(e) => e.preventDefault()}>
                <ThemeSwitcher />
              </DropdownMenuItem>
              <DropdownMenuItem asChild onSelect={(e) => e.preventDefault()}>
                <EcoModeSwitcher />
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem onClick={openAvatarUpload}>
                  <UserRound aria-hidden="true" />
                  {t("changeAvatar")}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={openUpdatePassword}>
                  <Key aria-hidden="true" />
                  {t("changePassword")}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={openShortcuts}>
                  <Keyboard className="size-4" aria-hidden="true" />
                  <span>{t("shortcuts")}</span>
                  <kbd className="ml-auto text-[10px] font-mono px-1 py-0.5 rounded bg-muted border border-border">?</kbd>
                </DropdownMenuItem>
                <PwaInstallMenuItem />
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={logoutUser}>
                <LogOutIcon aria-hidden="true" />
                {t("signOut")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </SidebarMenuItem>
      </SidebarMenu>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={changeAvatarFile}
      />
      <AvatarUpload
        open={avatarOpen}
        image={image}
        onOpenChange={setAvatarOpen}
        onAvatarChange={updateAvatar}
      />
      <UpdatePassword
        open={passwordOpen}
        onOpenChange={setPasswordOpen}
      />
    </>
  )
}
