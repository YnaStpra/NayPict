"use client"

import { Clock, Laptop, LoaderCircle, LogOut, Monitor, RefreshCw, Smartphone, Tablet } from "lucide-react"
import { useLocale } from "next-intl"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { formatRelativeTime } from "@/lib/date"
import { type ActiveSessionVo } from "@/server/entity/vo/session"

interface SessionListProps {
  sessions: ActiveSessionVo[]
  loading: boolean
  loadError?: string | null
  revokingId: string | null
  currentBadgeLabel?: string
  emptyMessage?: string
  onRetry?: () => void
  onRevoke: (uuid: string) => void
}

function getDeviceIcon(deviceType?: string) {
  switch (deviceType?.toLowerCase()) {
    case "mobile":
    case "phone":
      return <Smartphone className="size-4.5 text-muted-foreground shrink-0" aria-hidden="true" />
    case "tablet":
      return <Tablet className="size-4.5 text-muted-foreground shrink-0" aria-hidden="true" />
    case "desktop":
      return <Monitor className="size-4.5 text-muted-foreground shrink-0" aria-hidden="true" />
    default:
      return <Laptop className="size-4.5 text-muted-foreground shrink-0" aria-hidden="true" />
  }
}

export function SessionList({
  sessions,
  loading,
  loadError,
  revokingId,
  currentBadgeLabel = "This Device",
  emptyMessage = "No active sessions found.",
  onRetry,
  onRevoke,
}: SessionListProps) {
  const locale = useLocale()

  if (loading && sessions.length === 0) {
    return (
      <div className="flex items-center justify-center py-8 text-muted-foreground">
        <LoaderCircle className="size-5 animate-spin text-primary" aria-hidden="true" />
      </div>
    )
  }

  if (loadError && sessions.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-2.5 py-6 text-center rounded-xl border border-destructive/30 bg-destructive/5 px-4">
        <p className="text-xs font-medium text-destructive">{loadError}</p>
        {onRetry && (
          <Button type="button" variant="outline" size="sm" onClick={onRetry} className="min-h-9 gap-1.5 text-xs">
            <RefreshCw className="size-3.5" aria-hidden="true" />
            Retry
          </Button>
        )}
      </div>
    )
  }

  if (sessions.length === 0) {
    return (
      <div className="text-center py-6 text-sm text-muted-foreground bg-muted/20 rounded-xl border border-dashed">
        {emptyMessage}
      </div>
    )
  }

  return (
    <div className="divide-y rounded-xl border border-border/60 overflow-hidden bg-card/50">
      {sessions.map((session) => (
        <div
          key={session.uuid}
          className="flex flex-col sm:flex-row sm:items-center justify-between p-3.5 sm:px-4 gap-3 hover:bg-muted/30 transition-colors"
        >
          <div className="flex items-start gap-3 min-w-0">
            <div className="p-2 rounded-lg bg-muted border border-border/50 shrink-0 mt-0.5 sm:mt-0">
              {getDeviceIcon(session.deviceType)}
            </div>

            <div className="space-y-0.5 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-medium text-foreground truncate max-w-[220px] sm:max-w-xs">
                  {session.deviceLabel || "Web Browser"}
                </span>
                {session.isCurrent && (
                  <Badge className="bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/25 text-[11px] py-0 px-2 font-medium">
                    {currentBadgeLabel}
                  </Badge>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                <span>IP: {session.ip || "Unknown"}</span>
                <span aria-hidden="true">•</span>
                <span className="inline-flex items-center gap-1">
                  <Clock className="size-3" aria-hidden="true" />
                  {session.isCurrent
                    ? "Active now"
                    : `Active ${formatRelativeTime(session.lastActive ?? session.createdAt, locale)}`}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center self-end sm:self-center shrink-0">
            {!session.isCurrent ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-10 sm:min-h-8 h-auto text-xs text-destructive hover:text-destructive hover:bg-destructive/10 cursor-pointer gap-1"
                onClick={() => onRevoke(session.uuid)}
                disabled={revokingId === session.uuid}
              >
                {revokingId === session.uuid ? (
                  <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <LogOut className="size-3.5" aria-hidden="true" />
                )}
                <span>{revokingId === session.uuid ? "Revoking..." : "Revoke"}</span>
              </Button>
            ) : (
              <span className="text-xs text-emerald-800 dark:text-emerald-300 font-medium px-2 py-1">
                Active
              </span>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}
