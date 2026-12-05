"use client"

import { useCallback, useEffect, useState } from "react"
import { LogOut, RefreshCw } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { AlertDialogDestructive } from "@/components/common/alert-destructive"
import { SettingItem } from "@/components/setting/setting-item"
import { SessionList } from "@/components/setting/session-list"
import { listSessions, revokeSession, revokeOtherSessions } from "@/request/session"
import { type ActiveSessionVo } from "@/server/entity/vo/session"

export function ActiveSessionsCard() {
  const [sessions, setSessions] = useState<ActiveSessionVo[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [revokingId, setRevokingId] = useState<string | null>(null)
  const [revokingAll, setRevokingAll] = useState(false)
  const [confirmRevokeAllOpen, setConfirmRevokeAllOpen] = useState(false)

  const fetchSessions = useCallback(() => {
    setLoading(true)
    setLoadError(null)
    listSessions()
      .then((res) => {
        if (res && Array.isArray(res)) {
          setSessions(res)
        }
      })
      .catch((err) => {
        console.error("Failed to load active sessions:", err)
        setLoadError("Could not load active sessions.")
      })
      .finally(() => {
        setLoading(false)
      })
  }, [])

  useEffect(() => {
    fetchSessions()
  }, [fetchSessions])

  async function handleRevoke(uuid: string) {
    setRevokingId(uuid)
    try {
      await revokeSession(uuid)
      toast.success("Session revoked")
      setSessions((prev) => prev.filter((s) => s.uuid !== uuid))
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to revoke session")
    } finally {
      setRevokingId(null)
    }
  }

  async function confirmRevokeAll() {
    setConfirmRevokeAllOpen(false)
    setRevokingAll(true)
    try {
      await revokeOtherSessions()
      toast.success("Logged out from all other devices")
      setSessions((prev) => prev.filter((s) => s.isCurrent))
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to revoke other sessions")
    } finally {
      setRevokingAll(false)
    }
  }

  const otherSessionsCount = sessions.filter((s) => !s.isCurrent).length

  return (
    <>
      <SettingItem
        title="Active Sessions"
        description="Manage active devices and sign out unrecognized sessions."
      >
        <div className="w-full flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
            <span className="text-xs text-muted-foreground font-medium">
              {sessions.length} active {sessions.length === 1 ? "device" : "devices"}
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={fetchSessions}
                disabled={loading}
                className="min-h-10 sm:min-h-8 h-auto px-2.5 text-xs"
              >
                <RefreshCw className={`h-3.5 w-3.5 mr-1 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
                Refresh
              </Button>
              {otherSessionsCount > 0 && (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  onClick={() => setConfirmRevokeAllOpen(true)}
                  disabled={revokingAll}
                  className="min-h-10 sm:min-h-8 h-auto px-3 text-xs"
                >
                  <LogOut className="h-3.5 w-3.5 mr-1" aria-hidden="true" />
                  {revokingAll ? "Logging out..." : "Log Out Other Devices"}
                </Button>
              )}
            </div>
          </div>

          <SessionList
            sessions={sessions}
            loading={loading}
            loadError={loadError}
            revokingId={revokingId}
            currentBadgeLabel="This Device"
            emptyMessage="No active sessions detected."
            onRetry={fetchSessions}
            onRevoke={handleRevoke}
          />
        </div>
      </SettingItem>

      <AlertDialogDestructive
        open={confirmRevokeAllOpen}
        onOpenChange={setConfirmRevokeAllOpen}
        title="Log out all other devices?"
        description="Only your current browser session will remain active."
        onConfirm={confirmRevokeAll}
      />
    </>
  )
}
