"use client"

import { useEffect } from "react"
import { Archive, CheckCheck, FolderMinusIcon, FolderPlusIcon, RotateCcwIcon, SlidersHorizontal, Trash2Icon, XIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"

interface PhotoSelectionDrawerProps {
  open: boolean
  selectedCount?: number
  onClose: () => void
  onDelete: () => void
  onSelectAll: () => void
  onRestore?: () => void
  onAlbumOpen?: () => void
  onAlbumRemove?: () => void
  onBatchEdit?: () => void
  onBatchDownload?: () => void
}

// Render the top action drawer in photo multi-select state.
export function PhotoSelectionDrawer({
  open,
  selectedCount = 0,
  onClose,
  onDelete,
  onSelectAll,
  onRestore,
  onAlbumOpen,
  onAlbumRemove,
  onBatchEdit,
  onBatchDownload,
}: PhotoSelectionDrawerProps) {
  useEffect(() => {
    if (!open) {
      return
    }

    // Press Esc to close the selection drawer and clear photo selection.
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onClose()
      }
    }

    window.addEventListener("keydown", handleKeyDown)

    return () => {
      window.removeEventListener("keydown", handleKeyDown)
    }
  }, [open, onClose])

  return (
    <div
      className={[
        "fixed inset-x-0 top-0 z-40 border-b border-border bg-background/95 transition-all duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] shadow-sm",
        open ? "translate-y-0 opacity-100" : "-translate-y-full opacity-0 pointer-events-none shadow-none",
      ].join(" ")}
    >
      <TooltipProvider>
        <div className="relative flex min-h-14 sm:min-h-12 items-center justify-between gap-2 px-2.5 sm:px-6 overflow-x-auto no-scrollbar">
          <div className="flex items-center gap-3">
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={onClose}
              aria-label="Cancel selection"
              className="rounded-full"
            >
              <XIcon className="size-4" />
            </Button>
            {selectedCount > 0 && (
              <span className="text-xs sm:text-sm font-semibold text-foreground">
                {selectedCount} item{selectedCount > 1 ? "s" : ""} selected
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 sm:gap-1.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button size="icon-sm" variant="ghost" onClick={onSelectAll} aria-label="Select all items">
                  <CheckCheck className="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">Select first 100</TooltipContent>
            </Tooltip>

            {onBatchEdit && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={onBatchEdit}
                    aria-label="Batch edit metadata"
                    className="min-h-10 sm:min-h-8 h-auto gap-1.5 text-xs font-medium border-primary/40 text-primary hover:bg-primary/10"
                  >
                    <SlidersHorizontal className="size-3.5" aria-hidden="true" />
                    <span className="hidden sm:inline">Edit Metadata</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">Edit Visibility, Date & Location</TooltipContent>
              </Tooltip>
            )}

            {onBatchDownload && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={onBatchDownload}
                    aria-label="Download selected as ZIP"
                    className="min-h-10 sm:min-h-8 h-auto gap-1.5 text-xs font-medium border-sky-500/40 text-sky-700 dark:text-sky-300 hover:bg-sky-500/10"
                  >
                    <Archive className="size-3.5" />
                    <span className="hidden sm:inline">Download ZIP</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">Download as ZIP archive</TooltipContent>
              </Tooltip>
            )}

            {onAlbumOpen && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button size="icon-sm" variant="ghost" onClick={onAlbumOpen} aria-label="Add to album">
                    <FolderPlusIcon className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">Add to Album</TooltipContent>
              </Tooltip>
            )}

            {onAlbumRemove && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button size="icon-sm" variant="ghost" onClick={onAlbumRemove} aria-label="Remove from album">
                    <FolderMinusIcon className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">Remove from Album</TooltipContent>
              </Tooltip>
            )}

            {onRestore && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button size="icon-sm" variant="ghost" onClick={onRestore} aria-label="Restore items">
                    <RotateCcwIcon className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">Restore Items</TooltipContent>
              </Tooltip>
            )}

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  onClick={onDelete}
                  aria-label="Delete items"
                  className="hover:text-red-500 hover:bg-red-500/10"
                >
                  <Trash2Icon className="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">Move to Trash</TooltipContent>
            </Tooltip>
          </div>
        </div>
      </TooltipProvider>
    </div>
  )
}
