"use client"

import { useEffect, useState, useCallback } from "react"
import { useRouter } from "next/navigation"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { AlertDialogDestructive } from "@/components/common/alert-destructive"
import { SessionList } from "@/components/setting/session-list"
import { listSessions, revokeSession, revokeOtherSessions } from "@/request/session"
import { getTotpStatus } from "@/request/totp"
import { getSecurityAuditLogs, exportSecurityAuditLogs, type SecurityAuditRecord } from "@/request/audit"
import { type ActiveSessionVo } from "@/server/entity/vo/session"
import { humanizeError } from "@/lib/error-formatter"
import { toast } from "sonner"
import {
  ShieldCheck,
  KeyRound,
  RefreshCw,
  LogOut,
  CheckCircle2,
  LoaderCircle,
  ExternalLink,
  Activity,
  Download,
} from "lucide-react"

interface AdminSecurityCardProps {
  has2Fa?: boolean
  className?: string
}

export function AdminSecurityCard({ has2Fa: initial2Fa, className = "" }: AdminSecurityCardProps) {
  const router = useRouter()
  const [sessions, setSessions] = useState<ActiveSessionVo[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [has2Fa, setHas2Fa] = useState(Boolean(initial2Fa))
  const [revokingUuid, setRevokingUuid] = useState<string | null>(null)
  const [revokingAll, setRevokingAll] = useState(false)
  const [confirmRevokeAllOpen, setConfirmRevokeAllOpen] = useState(false)

  // Security Audit Trail state
  const [auditLogs, setAuditLogs] = useState<SecurityAuditRecord[]>([])
  const [loadingLogs, setLoadingLogs] = useState(false)
  const [logsError, setLogsError] = useState<string | null>(null)
  const [exportingLogs, setExportingLogs] = useState(false)
  const [logFilter, setLogFilter] = useState<'ALL' | 'CRITICAL' | 'WARNING' | 'INFO'>('ALL')

  const fetchAuditLogs = useCallback(async () => {
    setLoadingLogs(true)
    setLogsError(null)
    try {
      const logs = await getSecurityAuditLogs({ limit: 60 })
      setAuditLogs(Array.isArray(logs) ? logs : [])
    } catch (err) {
      console.error("Failed to load security audit logs:", err)
      setLogsError("Failed to load security audit logs.")
    } finally {
      setLoadingLogs(false)
    }
  }, [])

  const fetchSecurityData = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    setLogsError(null)
    try {
      const [sessionList, totpInfo, logs] = await Promise.all([
        listSessions(),
        getTotpStatus().catch(() => null),
        getSecurityAuditLogs({ limit: 60 }).catch(() => {
          setLogsError("Failed to load security audit logs.")
          return []
        }),
      ])

      setSessions(sessionList || [])
      if (totpInfo) {
        setHas2Fa(Boolean(totpInfo.enabled))
      }
      if (Array.isArray(logs)) {
        setAuditLogs(logs)
      }
    } catch (err) {
      console.error("Failed to load security state:", err)
      setLoadError("Could not load session and security data.")
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchSecurityData()
  }, [fetchSecurityData])

  const handleExportAuditLogs = async () => {
    setExportingLogs(true)
    try {
      const exportData = await exportSecurityAuditLogs()
      const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: "application/json" })
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = url
      a.download = `naypict-audit-forensic-${new Date().toISOString().slice(0, 10)}.json`
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.URL.revokeObjectURL(url)
      toast.success("Forensic audit logs exported successfully.")
      void fetchAuditLogs()
    } catch (err) {
      toast.error(humanizeError(err, "Failed to export forensic audit logs."))
    } finally {
      setExportingLogs(false)
    }
  }

  const handleRevokeSession = async (uuid: string) => {
    setRevokingUuid(uuid)
    try {
      const ok = await revokeSession(uuid)
      if (ok) {
        toast.success("Device session revoked successfully.")
        setSessions((prev) => prev.filter((s) => s.uuid !== uuid))
      }
    } catch (err) {
      toast.error(humanizeError(err, "Failed to revoke device session."))
    } finally {
      setRevokingUuid(null)
    }
  }

  const handleRevokeOtherSessions = async () => {
    setConfirmRevokeAllOpen(false)
    setRevokingAll(true)
    try {
      const ok = await revokeOtherSessions()
      if (ok) {
        toast.success("All other active device sessions have been revoked.")
        setSessions((prev) => prev.filter((s) => s.isCurrent))
      }
    } catch (err) {
      toast.error(humanizeError(err, "Failed to revoke other sessions."))
    } finally {
      setRevokingAll(false)
    }
  }

  const otherSessionsCount = sessions.filter((s) => !s.isCurrent).length

  const filteredLogs = auditLogs.filter((log) => {
    if (logFilter === 'ALL') return true
    return log.severity === logFilter
  })

  return (
    <Card className={`border-border/80 shadow-sm overflow-hidden ${className}`}>
      <CardHeader className="border-b bg-muted/20 pb-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <ShieldCheck className="size-5 text-primary" />
              <CardTitle className="text-lg font-semibold">Security & Active Sessions</CardTitle>
            </div>
            <CardDescription className="text-xs">
              Review active device sessions, 2FA status, and recent security events.
            </CardDescription>
          </div>

          <div className="flex items-center gap-2 self-start sm:self-auto">
            <Button
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 text-xs cursor-pointer"
              onClick={fetchSecurityData}
              disabled={loading}
            >
              <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>Refresh</span>
            </Button>
          </div>
        </div>

        {/* Security Posture Status Badges */}
        <div className="flex flex-wrap items-center gap-2 pt-3">
          {/* Administrator Role Badge */}
          <Badge className="bg-primary/15 text-primary border-primary/30 gap-1.5 py-1 px-2.5">
            <ShieldCheck className="size-3.5" />
            <span>Admin Access</span>
          </Badge>

          {/* 2FA Status Badge */}
          {has2Fa ? (
            <Badge className="bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/30 gap-1.5 py-1 px-2.5">
              <CheckCircle2 className="size-3.5" aria-hidden="true" />
              <span>2FA Protected</span>
            </Badge>
          ) : (
            <button
              type="button"
              onClick={() => router.push("/settings")}
              className="inline-flex items-center gap-1.5 rounded-full border border-primary/30 text-foreground hover:bg-muted cursor-pointer min-h-9 sm:min-h-7 py-1 px-2.5 text-xs font-medium transition-colors"
            >
              <KeyRound className="size-3.5 text-primary" aria-hidden="true" />
              <span>Configure 2FA</span>
              <ExternalLink className="size-3 ml-0.5 opacity-60" aria-hidden="true" />
            </button>
          )}
        </div>
      </CardHeader>

      <CardContent className="p-4 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-medium text-muted-foreground">
            Connected devices ({sessions.length})
          </div>

          {otherSessionsCount > 0 && (
            <Button
              type="button"
              variant="destructive"
              size="sm"
              className="min-h-10 sm:min-h-8 h-auto text-xs gap-1.5 px-3 cursor-pointer"
              onClick={() => setConfirmRevokeAllOpen(true)}
              disabled={revokingAll}
            >
              {revokingAll ? (
                <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <LogOut className="size-3.5" aria-hidden="true" />
              )}
              <span>Revoke {otherSessionsCount} Other {otherSessionsCount === 1 ? "Session" : "Sessions"}</span>
            </Button>
          )}
        </div>

        {/* Sessions List */}
        <SessionList
          sessions={sessions}
          loading={loading}
          loadError={loadError}
          revokingId={revokingUuid}
          currentBadgeLabel="Current Device"
          onRetry={fetchSecurityData}
          onRevoke={handleRevokeSession}
        />
      </CardContent>

      <AlertDialogDestructive
        open={confirmRevokeAllOpen}
        onOpenChange={setConfirmRevokeAllOpen}
        title="Revoke all other sessions?"
        description="Only your current device session will remain active."
        onConfirm={handleRevokeOtherSessions}
      />

      {/* Live Forensic Security Audit Trail */}
      <div className="border-t bg-muted/10 p-4 sm:p-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <Activity className="size-4 text-primary" />
              <h3 className="text-sm font-semibold text-foreground">Security Audit Trail</h3>
              <Badge variant="outline" className="text-[10px] py-0 px-1.5 font-normal">
                Forensic Feed
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              Immutable activity log of administrative operations, authentication events, and high-risk actions.
            </p>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            {(['ALL', 'CRITICAL', 'WARNING', 'INFO'] as const).map((filter) => (
              <Button
                key={filter}
                type="button"
                variant={logFilter === filter ? 'default' : 'outline'}
                size="sm"
                className="min-h-9 sm:min-h-7 h-auto text-[11px] px-2.5 rounded-full cursor-pointer"
                onClick={() => setLogFilter(filter)}
              >
                {filter === 'ALL' ? 'All' : filter.charAt(0) + filter.slice(1).toLowerCase()}
              </Button>
            ))}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-9 sm:size-7 ml-1 text-muted-foreground hover:text-foreground cursor-pointer"
              onClick={fetchAuditLogs}
              disabled={loadingLogs}
              aria-label="Refresh Audit Trail"
              title="Refresh Audit Trail"
            >
              <RefreshCw className={`size-3.5 ${loadingLogs ? 'animate-spin' : ''}`} aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-9 sm:min-h-7 h-auto text-[11px] gap-1 px-2.5 rounded-full cursor-pointer text-muted-foreground hover:text-foreground"
              onClick={handleExportAuditLogs}
              disabled={exportingLogs}
              title="Export Audit Logs (JSON)"
            >
              {exportingLogs ? (
                <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="size-3" aria-hidden="true" />
              )}
              <span>Export</span>
            </Button>
          </div>
        </div>

        {loadingLogs && auditLogs.length === 0 ? (
          <div className="flex items-center justify-center p-6 text-xs text-muted-foreground gap-2">
            <LoaderCircle className="size-4 animate-spin text-primary" aria-hidden="true" />
            <span>Loading security audit records...</span>
          </div>
        ) : logsError && auditLogs.length === 0 ? (
          <div className="p-6 text-center text-xs text-destructive bg-destructive/5 rounded-lg border border-destructive/30 space-y-2">
            <p>{logsError}</p>
            <Button type="button" variant="outline" size="sm" onClick={fetchAuditLogs} className="text-xs">
              Retry
            </Button>
          </div>
        ) : filteredLogs.length === 0 ? (
          <div className="p-6 text-center text-xs text-muted-foreground bg-muted/20 rounded-lg border border-border/40">
            No audit records found matching selected filter.
          </div>
        ) : (
          <div className="rounded-lg border border-border/60 bg-background/50 divide-y divide-border/40 max-h-72 overflow-y-auto">
            {filteredLogs.map((log) => (
              <div
                key={log.id}
                className="p-3 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-muted/30 transition-colors"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge
                      className={
                        log.severity === 'CRITICAL'
                          ? 'bg-rose-500/15 text-rose-800 dark:text-rose-300 border-rose-500/20 text-[10px] py-0 px-1.5 font-medium'
                          : log.severity === 'WARNING'
                          ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/20 text-[10px] py-0 px-1.5 font-medium'
                          : 'bg-sky-500/15 text-sky-800 dark:text-sky-300 border-sky-500/20 text-[10px] py-0 px-1.5 font-medium'
                      }
                    >
                      {log.severity}
                    </Badge>
                    <span className="font-mono font-medium text-foreground text-[11px]">
                      {log.action}
                    </span>
                    {log.targetId && (
                      <span className="text-[11px] text-muted-foreground font-mono bg-muted px-1.5 py-0.2 rounded">
                        target: {log.targetId.slice(0, 12)}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                    <span>IP: {log.clientIp || 'Unknown'}</span>
                    <span>•</span>
                    <span>User: {log.userId || 'system'}</span>
                    {log.details && Object.keys(log.details).length > 0 && (
                      <>
                        <span>•</span>
                        <span className="truncate max-w-[240px] text-muted-foreground/80 font-mono">
                          {JSON.stringify(log.details)}
                        </span>
                      </>
                    )}
                  </div>
                </div>

                <div className="shrink-0 text-[11px] text-muted-foreground sm:text-right">
                  {new Date(log.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                  <div className="text-[10px] text-muted-foreground/70">
                    {new Date(log.timestamp).toLocaleDateString([], { month: 'short', day: 'numeric' })}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </Card>
  )
}
