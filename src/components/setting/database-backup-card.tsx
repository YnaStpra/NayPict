"use client"

import { useEffect, useState } from "react"
import { Database, Download, Lock, RefreshCw, HardDrive, ShieldCheck, KeyRound } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { SettingItem } from "@/components/setting/setting-item"
import { downloadEncryptedBackup, getBackupStats } from "@/request/backup"
import { type DatabaseStatsVo } from "@/server/service/backup-service"
import { formatRelativeTime } from "@/lib/date"
import { useLocale } from "next-intl"

export function DatabaseBackupCard() {
  const locale = useLocale()
  // stats: Stores database backup metrics (size, last modified)
  const [stats, setStats] = useState<DatabaseStatsVo | null>(null)
  // loadingStats: Indicates stats fetching is in progress
  const [loadingStats, setLoadingStats] = useState(true)
  const [statsError, setStatsError] = useState<string | null>(null)
  // password: User-entered encryption password for AES-256-GCM snapshot
  const [password, setPassword] = useState("")
  // downloading: Indicates encrypted backup generation & download in progress
  const [downloading, setDownloading] = useState(false)

  // Fetch database metrics from backend
  function fetchStats() {
    setLoadingStats(true)
    setStatsError(null)
    getBackupStats()
      .then((res) => {
        if (res) setStats(res)
      })
      .catch((err) => {
        console.warn("Failed to load database stats:", err)
        setStatsError("Unable to load database metrics.")
      })
      .finally(() => {
        setLoadingStats(false)
      })
  }

  useEffect(() => {
    fetchStats()
  }, [])

  // Trigger encrypted backup creation and browser download
  async function handleDownloadBackup() {
    setDownloading(true)
    try {
      await downloadEncryptedBackup(password.trim() || undefined)
      toast.success("Encrypted backup downloaded")
      setPassword("")
      fetchStats()
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Could not export backup")
    } finally {
      setDownloading(false)
    }
  }

  return (
    <SettingItem
      title="Database Backup"
      description="Create an encrypted snapshot (AES-256-GCM) of your gallery database."
    >
      <div className="w-full flex flex-col gap-3">
        {/* Database Metric Badges */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div className="flex items-center gap-2.5 p-2.5 rounded-lg border bg-muted/30">
            <HardDrive className="size-4 stroke-[1.5] text-muted-foreground shrink-0" aria-hidden="true" />
            <div className="flex flex-col min-w-0">
              <span className="text-[11px] text-muted-foreground">Format & Encryption</span>
              <span className="text-xs font-semibold truncate">Gzip JSON • AES-256-GCM</span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 p-2.5 rounded-lg border bg-muted/30">
            <Database className="size-4 stroke-[1.5] text-muted-foreground shrink-0" aria-hidden="true" />
            <div className="flex flex-col min-w-0">
              <span className="text-[11px] text-muted-foreground">Database Size</span>
              <span className="text-xs font-semibold truncate tabular-nums">
                {loadingStats ? (
                  "Checking..."
                ) : statsError ? (
                  <button type="button" onClick={fetchStats} className="text-destructive underline cursor-pointer">
                    Retry loading
                  </button>
                ) : (
                  stats?.sizeFormatted || "0 B"
                )}
                {!statsError && stats?.lastModified ? (
                  <span className="text-[10px] text-muted-foreground font-normal ml-1.5">
                    (Updated {formatRelativeTime(stats.lastModified, locale)})
                  </span>
                ) : null}
              </span>
            </div>
          </div>
        </div>

        {/* Encryption Password & Action */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1">
          <div className="relative flex-1">
            <KeyRound className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" aria-hidden="true" />
            <Input
              id="backup-encryption-password"
              aria-label="Optional backup encryption password"
              type="password"
              placeholder="Backup password (optional)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={downloading}
              className="pl-9 text-xs min-h-11 sm:min-h-9 h-auto"
            />
          </div>

          <Button
            type="button"
            onClick={handleDownloadBackup}
            disabled={downloading}
            className="min-h-11 sm:min-h-9 h-auto px-4 text-xs font-medium shrink-0"
          >
            {downloading ? (
              <RefreshCw className="size-3.5 animate-spin mr-1.5" />
            ) : (
              <Download className="size-3.5 stroke-[1.5] mr-1.5" />
            )}
            {downloading ? "Exporting..." : "Export backup"}
          </Button>
        </div>

        <p className="text-[11px] text-muted-foreground">
          Backups are compressed with gzip and encrypted with AES-256-GCM. Without a custom password, the server master key is used.
        </p>
      </div>
    </SettingItem>
  )
}
