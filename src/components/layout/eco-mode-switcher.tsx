"use client"

import type * as React from "react"
import { Leaf } from "lucide-react"
import { useTranslations } from "next-intl"
import { useAdaptivePerformance, setEcoModeOverride } from "@/hooks/use-adaptive-performance"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

interface EcoModeSwitcherProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  iconOnly?: boolean
}

// Render the battery and data-saver Eco Mode toggle button.
export function EcoModeSwitcher({ iconOnly = false, className, onClick, ...props }: EcoModeSwitcherProps) {
  const { isEcoMode, ecoModeOverride } = useAdaptivePerformance()
  const t = useTranslations("layout.eco")

  const cycleMode = (e: React.MouseEvent<HTMLButtonElement>) => {
    const nextMode =
      ecoModeOverride === "auto"
        ? (isEcoMode ? "force-off" : "force-on")
        : ecoModeOverride === "force-on"
        ? "force-off"
        : "auto"
    setEcoModeOverride(nextMode)
    onClick?.(e)
  }

  const modeLabel =
    ecoModeOverride === "auto"
      ? (isEcoMode ? t("autoActive") : t("auto"))
      : ecoModeOverride === "force-on"
      ? t("on")
      : t("off")

  const tooltipText = t("description", { mode: modeLabel })

  if (iconOnly) {
    return (
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={cycleMode}
              className={cn(
                "flex size-11 md:size-8 items-center justify-center rounded-lg transition-colors duration-150 cursor-pointer select-none",
                isEcoMode
                  ? "text-emerald-700 dark:text-emerald-400 bg-emerald-500/15 hover:bg-emerald-500/20"
                  : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
                className
              )}
              aria-label={tooltipText}
              {...props}
            >
              <Leaf className={`size-4 ${isEcoMode ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground"}`} aria-hidden="true" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right">
            {tooltipText}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    )
  }

  return (
    <button
      type="button"
      onClick={cycleMode}
      className={cn(
        "flex items-center justify-between gap-2 w-full min-h-11 md:min-h-8 px-2.5 py-1.5 rounded-lg text-xs font-medium text-sidebar-foreground hover:bg-sidebar-accent/80 transition-colors duration-150 cursor-pointer select-none",
        className
      )}
      aria-label={tooltipText}
      aria-pressed={isEcoMode}
      {...props}
    >
      <div className="flex items-center gap-2">
        <Leaf className={`size-4 shrink-0 ${isEcoMode ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground"}`} aria-hidden="true" />
        <span className="truncate">{t("label")}</span>
      </div>
      <span
        className={`px-1.5 py-0.5 rounded text-[11px] font-semibold tracking-wide border transition-colors ${
          isEcoMode
            ? "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/30"
            : "bg-muted text-muted-foreground border-border/50"
        }`}
      >
        {modeLabel}
      </span>
    </button>
  )
}
