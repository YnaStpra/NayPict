"use client"

import type * as React from "react"
import { MoonIcon, SunIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useApp } from "@/app/provider"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

interface ThemeSwitcherProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  iconOnly?: boolean
}

// Render the theme switch toggle button for light and dark appearance modes.
export function ThemeSwitcher({ iconOnly = false, className, onClick, ...props }: ThemeSwitcherProps) {
  const { theme, toggleTheme } = useApp()
  const t = useTranslations("layout.theme")
  const isDark = theme === "dark"
  const actionLabel = isDark ? t("switchToLight") : t("switchToDark")

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    toggleTheme()
    onClick?.(e)
  }

  if (iconOnly) {
    return (
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={handleClick}
              className={cn(
                "flex size-11 md:size-8 items-center justify-center rounded-lg text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground transition-colors duration-150 cursor-pointer select-none",
                className
              )}
              aria-label={actionLabel}
              {...props}
            >
              {isDark ? (
                <MoonIcon className="size-4 stroke-[1.5] text-muted-foreground" aria-hidden="true" />
              ) : (
                <SunIcon className="size-4 stroke-[1.5] text-muted-foreground" aria-hidden="true" />
              )}
            </button>
          </TooltipTrigger>
          <TooltipContent side="right">
            {actionLabel}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    )
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      className={cn(
        "flex items-center justify-between gap-2 w-full min-h-11 md:min-h-8 px-2.5 py-1.5 rounded-lg text-xs font-medium text-sidebar-foreground hover:bg-sidebar-accent/80 transition-colors duration-150 cursor-pointer select-none",
        className
      )}
      aria-label={actionLabel}
      aria-pressed={isDark}
      {...props}
    >
      <div className="flex items-center gap-2">
        {isDark ? (
          <MoonIcon className="size-4 stroke-[1.5] text-muted-foreground shrink-0" aria-hidden="true" />
        ) : (
          <SunIcon className="size-4 stroke-[1.5] text-muted-foreground shrink-0" aria-hidden="true" />
        )}
        <span className="truncate">{isDark ? t("dark") : t("light")}</span>
      </div>
      <div
        aria-hidden="true"
        className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 border-transparent transition-colors duration-150 ease-out ${
          isDark ? "bg-foreground/80" : "bg-neutral-300 dark:bg-neutral-700"
        }`}
      >
        <span
          className={`pointer-events-none inline-block size-4 transform rounded-full bg-background shadow-sm ring-0 transition-transform duration-150 ease-out ${
            isDark ? "translate-x-4" : "translate-x-0"
          }`}
        />
      </div>
    </button>
  )
}
