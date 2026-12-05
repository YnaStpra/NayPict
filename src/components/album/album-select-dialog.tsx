"use client"

import { useState } from "react"
import { useTranslations } from "next-intl"
import { PlusIcon, CheckIcon } from "lucide-react"
import { toast } from "sonner"

import { Dialog } from "@/components/common/dialog"
import { Checkbox } from "@/components/ui/checkbox"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { useAlbumStore } from "@/store/album-store"
import { albumAdd } from "@/request/album"
import { useApp } from "@/app/provider"
import { toProxyMediaUrl } from "@/lib/url"

interface AlbumSelectDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onAlbumSelect: (albumIds: string[]) => void
  initialSelectedAlbumIds?: string[]
}

// Render the album selection popup used when adding photos to an album.
export function AlbumSelectDialog({ open, onOpenChange, onAlbumSelect, initialSelectedAlbumIds }: AlbumSelectDialogProps) {
  const t = useTranslations("albums")
  const albums = useAlbumStore((state) => state.albums)
  const { refreshAlbums } = useApp()

  // selectedAlbumIds saves the currently selected album ID list.
  const [prevOpen, setPrevOpen] = useState(false)
  const [selectedAlbumIds, setSelectedAlbumIds] = useState<string[]>([])
  const [creating, setCreating] = useState(false)
  const [newAlbumName, setNewAlbumName] = useState("")

  // Sync state when dialog opens or closes
  if (open !== prevOpen) {
    setPrevOpen(open)
    if (open) {
      setSelectedAlbumIds(initialSelectedAlbumIds ?? [])
    } else {
      setSelectedAlbumIds([])
      setCreating(false)
      setNewAlbumName("")
    }
  }

  // Toggle album selection.
  function changeAlbum(albumId: string) {
    setSelectedAlbumIds((prev) => (
      prev.includes(albumId)
        ? prev.filter((item) => item !== albumId)
        : [...prev, albumId]
    ))
  }

  // Confirm selection and notify parent component.
  function selectAlbum(albumIds: string[]) {
    onAlbumSelect(albumIds)
    onOpenChange(false)
  }

  function saveAlbum() {
    selectAlbum(selectedAlbumIds)
  }

  // Handle new album creation directly inside the selection dialog.
  async function handleCreateNewAlbum() {
    const name = newAlbumName.trim()
    if (!name) return

    try {
      const res = await albumAdd({ name })
      await refreshAlbums()
      const rawRes = res as Record<string, unknown> | string | null
      const createdId = (typeof rawRes === "object" && rawRes !== null)
        ? (rawRes.data || rawRes.albumId)
        : rawRes

      if (createdId) {
        setSelectedAlbumIds((prev) => [...prev, String(createdId)])
      }

      toast.success(t("createSuccess", { name }))
      setNewAlbumName("")
      setCreating(false)
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to create new album"
      toast.error(message)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("addPhotosTitle")}
      showCloseButton={false}
      onConfirm={saveAlbum}
    >
      <div
        className="flex flex-col gap-3 max-h-[60dvh] overflow-auto pb-0.25 select-none"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Button / Form to create a new album on the fly */}
        {!creating ? (
          <Button
            type="button"
            variant="outline"
            className="w-full min-h-11 sm:min-h-9 h-auto justify-start gap-2 border-dashed text-sm text-foreground hover:bg-accent"
            onClick={() => setCreating(true)}
          >
            <PlusIcon className="size-4" aria-hidden="true" />
            <span>Create New Album</span>
          </Button>
        ) : (
          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 p-2 rounded-lg border bg-muted/30">
            <Input
              autoFocus
              aria-label="New album name"
              value={newAlbumName}
              placeholder={t("namePlaceholder", { defaultMessage: "New album name..." })}
              className="min-h-10 sm:h-9 text-sm bg-background flex-1 min-w-[140px]"
              onChange={(e) => setNewAlbumName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleCreateNewAlbum()
                if (e.key === "Escape") setCreating(false)
              }}
            />
            <Button size="sm" className="min-h-10 sm:min-h-9 h-auto shrink-0 gap-1" onClick={handleCreateNewAlbum}>
              <CheckIcon className="size-3.5" aria-hidden="true" />
              <span>Create</span>
            </Button>
            <Button size="sm" variant="ghost" className="min-h-10 sm:min-h-9 h-auto shrink-0" onClick={() => setCreating(false)}>
              Cancel
            </Button>
          </div>
        )}

        {!albums.length && (
          <div className="py-8 text-center text-sm text-muted-foreground">
            {t("empty")}
          </div>
        )}

        {!!albums.length && (
          <ItemGroup className="gap-2">
            {albums.map((album) => {
              const isInitiallyInAlbum = initialSelectedAlbumIds?.includes(album.albumId)
              const isSelected = selectedAlbumIds.includes(album.albumId)

              return (
                <Item
                  key={album.albumId}
                  variant="outline"
                  role="listitem"
                  className={`h-20.5 [contain-intrinsic-size:100%_82px] [content-visibility:auto] cursor-pointer transition-all ${
                    isSelected ? "border-primary/50 bg-primary/5" : ""
                  }`}
                  onClick={() => changeAlbum(album.albumId)}
                >
                  <ItemMedia variant="image" className="size-14 rounded-md">
                    {album.thumbnail ? (
                      <img
                        src={album.thumbnail}
                        alt={album.name}
                        onError={(e) => {
                          const el = e.currentTarget
                          if (el.src && !el.src.includes('/media/')) {
                            el.src = toProxyMediaUrl(el.src)
                          }
                        }}
                      />
                    ) : (
                      <span className="h-full w-full bg-muted" />
                    )}
                  </ItemMedia>
                  <ItemContent>
                    <div className="flex items-center gap-2">
                      <ItemTitle className="truncate font-medium">{album.name}</ItemTitle>
                      {isInitiallyInAlbum && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-1.5 py-0.25 text-[10px] font-semibold text-emerald-800 dark:text-emerald-300 border border-emerald-500/20 shrink-0">
                          In Album
                        </span>
                      )}
                    </div>
                    <ItemDescription>{album.photoTotal} items</ItemDescription>
                  </ItemContent>
                  <ItemContent className="flex-none">
                    <Checkbox
                      checked={isSelected}
                      aria-label={`Select ${album.name}`}
                      onClick={(event) => event.stopPropagation()}
                      onCheckedChange={() => changeAlbum(album.albumId)}
                    />
                  </ItemContent>
                </Item>
              )
            })}
          </ItemGroup>
        )}
      </div>
    </Dialog>
  )
}
