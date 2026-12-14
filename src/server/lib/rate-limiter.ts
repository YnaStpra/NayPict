import { eq, sql } from 'drizzle-orm'
import { cacheTab } from '@/server/entity/cache'
import { orm } from '@/server/infra/db'
import { cache, redisClient } from '@/server/infra/cache'

// This module provides a Distributed Rate Limiter supporting Upstash Redis REST, shared PostgreSQL DB cache, and local in-memory sliding window fallback.

export interface RateLimitConfig {
  /** Identifier name for the rate limiter bucket to avoid key collisions */
  name?: string
  /** Maximum number of allowed requests in the time window */
  limit: number
  /** Duration of the sliding window in milliseconds */
  windowMs: number
  /** Maximum distinct keys retained in local in-memory fallback (prevents OOM under key floods) */
  maxLocalKeys?: number
}

export interface RateLimitResult {
  allowed: boolean
  remaining: number
  resetMs: number
  total: number
}

export class DistributedRateLimiter {
  public readonly name: string
  public readonly limit: number
  public readonly windowMs: number
  private readonly maxLocalKeys: number
  private readonly localStore = new Map<string, number[]>()
  private lastCleanup = Date.now()

  constructor(config: RateLimitConfig) {
    this.name = config.name || 'default'
    this.limit = config.limit
    this.windowMs = config.windowMs
    this.maxLocalKeys = Math.max(100, config.maxLocalKeys ?? 10_000)
  }

  // Check and consume one or more request slots in the distributed sliding window.
  public async consume(key: string, weight = 1): Promise<RateLimitResult> {
    const cleanKey = key?.trim() || 'unknown'
    const redisKey = `ratelimit:${this.name}:${cleanKey}`
    const now = Date.now()

    // 1. First Priority: Atomic Upstash Redis REST if configured
    if (redisClient) {
      try {
        const pipelineResult = await redisClient.pipeline([
          ['INCRBY', redisKey, weight],
          ['PTTL', redisKey],
        ])

        if (pipelineResult && pipelineResult.length >= 2) {
          const total = Number(pipelineResult[0] || weight)
          let pttl = Number(pipelineResult[1])

          if (pttl <= 0) {
            // Set initial expiration TTL on new key
            await redisClient.command(['PEXPIRE', redisKey, this.windowMs])
            pttl = this.windowMs
          }

          const resetMs = Math.max(0, pttl)
          const allowed = total <= this.limit
          const remaining = Math.max(0, this.limit - total)

          return {
            allowed,
            remaining,
            resetMs,
            total,
          }
        }
      } catch (err) {
        console.warn(`[RATE-LIMITER] Redis rate limit pipeline error, falling back:`, err)
      }
    }

    // 2. Second Priority: Atomic PostgreSQL counter upsert (prevents parallel RMW races when Redis is absent)
    if (process.env.DATABASE_URL) {
      try {
        const nowSec = Math.floor(now / 1000)
        const windowSec = Math.max(1, Math.ceil(this.windowMs / 1000))
        const newExpireTime = nowSec + windowSec

        const res = await orm.execute(sql`
          INSERT INTO ${cacheTab} ("key", "value", "expire_time")
          VALUES (${redisKey}, ${String(weight)}, ${newExpireTime})
          ON CONFLICT ("key") DO UPDATE SET
            "value" = CASE
              WHEN ${cacheTab.expireTime} IS NOT NULL AND ${cacheTab.expireTime} <= ${nowSec}
                THEN ${String(weight)}
              WHEN ${cacheTab.value} ~ '^[0-9]+$'
                THEN (${cacheTab.value}::int + ${weight})::text
              ELSE ${String(weight)}
            END,
            "expire_time" = CASE
              WHEN ${cacheTab.expireTime} IS NOT NULL AND ${cacheTab.expireTime} <= ${nowSec}
                THEN ${newExpireTime}
              ELSE COALESCE(${cacheTab.expireTime}, ${newExpireTime})
            END
          RETURNING "value", "expire_time"
        `)

        const rows = (res as { rows?: Array<{ value?: string; expire_time?: number | null }> }).rows
        const row = rows?.[0]
        if (row) {
          const total = Math.max(weight, Number.parseInt(String(row.value || weight), 10) || weight)
          const expireSec = Number(row.expire_time ?? newExpireTime)
          const resetMs = Math.max(0, (expireSec - nowSec) * 1000)
          return {
            allowed: total <= this.limit,
            remaining: Math.max(0, this.limit - total),
            resetMs,
            total,
          }
        }
      } catch {
        // Fall through to local in-memory sliding window fallback
      }
    }

    // 3. Third Priority: Local in-memory sliding window fallback
    return this.consumeLocal(cleanKey, weight)
  }

  // Check current limit without consuming a token.
  public async check(key: string): Promise<RateLimitResult> {
    const cleanKey = key?.trim() || 'unknown'
    const redisKey = `ratelimit:${this.name}:${cleanKey}`
    const now = Date.now()

    if (redisClient) {
      try {
        const pipelineResult = await redisClient.pipeline([
          ['GET', redisKey],
          ['PTTL', redisKey],
        ])

        if (pipelineResult && pipelineResult.length >= 2) {
          const total = Number(pipelineResult[0] || 0)
          const pttl = Number(pipelineResult[1] || this.windowMs)
          const resetMs = Math.max(0, pttl > 0 ? pttl : this.windowMs)

          return {
            allowed: total < this.limit,
            remaining: Math.max(0, this.limit - total),
            resetMs,
            total,
          }
        }
      } catch (err) {
        console.warn(`[RATE-LIMITER] Redis check error, falling back:`, err)
      }
    }

    if (process.env.DATABASE_URL) {
      try {
        const nowSec = Math.floor(now / 1000)
        const [row] = await orm
          .select({ value: cacheTab.value, expireTime: cacheTab.expireTime })
          .from(cacheTab)
          .where(eq(cacheTab.key, redisKey))
          .limit(1)

        if (row && (row.expireTime === null || row.expireTime > nowSec)) {
          const total = Number.parseInt(String(row.value || '0'), 10) || 0
          const resetMs = row.expireTime ? Math.max(0, (row.expireTime - nowSec) * 1000) : this.windowMs
          return {
            allowed: total < this.limit,
            remaining: Math.max(0, this.limit - total),
            resetMs,
            total,
          }
        }
        return {
          allowed: true,
          remaining: this.limit,
          resetMs: this.windowMs,
          total: 0,
        }
      } catch {
        return this.checkLocal(cleanKey)
      }
    }

    return this.checkLocal(cleanKey)
  }

  // Reset rate limit records for a specific key (e.g. upon successful authentication).
  public async reset(key: string): Promise<void> {
    const cleanKey = key?.trim() || 'unknown'
    const redisKey = `ratelimit:${this.name}:${cleanKey}`
    this.localStore.delete(cleanKey)

    if (redisClient) {
      try {
        await redisClient.command(['DEL', redisKey])
      } catch {}
    }

    try {
      await cache.delete(redisKey)
    } catch {}
  }

  // Synchronous in-memory fallback helper
  private consumeLocal(key: string, weight = 1): RateLimitResult {
    this.cleanupStaleEntries()

    const now = Date.now()
    const windowStart = now - this.windowMs

    let timestamps = this.localStore.get(key) || []
    timestamps = timestamps.filter((ts) => ts > windowStart)

    if (!this.localStore.has(key) && this.localStore.size >= this.maxLocalKeys) {
      this.cleanupStaleEntries(true)
      while (this.localStore.size >= this.maxLocalKeys) {
        const oldestKey = this.localStore.keys().next().value
        if (oldestKey === undefined) break
        this.localStore.delete(oldestKey)
      }
    }

    const total = timestamps.length
    const oldest = timestamps[0] || now
    const resetMs = Math.max(0, oldest + this.windowMs - now)

    if (total + weight > this.limit) {
      this.localStore.set(key, timestamps)
      return {
        allowed: false,
        remaining: 0,
        resetMs,
        total,
      }
    }

    for (let i = 0; i < weight; i++) {
      timestamps.push(now)
    }
    this.localStore.set(key, timestamps)

    return {
      allowed: true,
      remaining: Math.max(0, this.limit - timestamps.length),
      resetMs,
      total: timestamps.length,
    }
  }

  private checkLocal(key: string): RateLimitResult {
    const now = Date.now()
    const windowStart = now - this.windowMs

    let timestamps = this.localStore.get(key) || []
    timestamps = timestamps.filter((ts) => ts > windowStart)

    const total = timestamps.length
    const oldest = timestamps[0] || now
    const resetMs = Math.max(0, oldest + this.windowMs - now)

    return {
      allowed: total < this.limit,
      remaining: Math.max(0, this.limit - total),
      resetMs,
      total,
    }
  }

  // Periodic cleanup of expired local keys
  private cleanupStaleEntries(force = false): void {
    const now = Date.now()
    if (!force && now - this.lastCleanup < 60_000) {
      return
    }
    this.lastCleanup = now
    const windowStart = now - this.windowMs

    for (const [key, timestamps] of this.localStore.entries()) {
      const validTimestamps = timestamps.filter((ts) => ts > windowStart)
      if (validTimestamps.length === 0) {
        this.localStore.delete(key)
      } else {
        this.localStore.set(key, validTimestamps)
      }
    }
  }
}

// Alias for backwards compatibility
export const SlidingWindowRateLimiter = DistributedRateLimiter

// 1. Login Rate Limiter: Max 5 failed attempts per 15 minutes per IP
export const loginRateLimiter = new DistributedRateLimiter({
  name: 'login',
  limit: 5,
  windowMs: 15 * 60 * 1000, // 15 minutes
})

// 2. Download Rate Limiter: Max 30 original downloads per 5 minutes per IP
export const downloadRateLimiter = new DistributedRateLimiter({
  name: 'download',
  limit: 30,
  windowMs: 5 * 60 * 1000, // 5 minutes
})

// 3. Comment Rate Limiter: Max 10 comments per 1 minute per IP
export const commentRateLimiter = new DistributedRateLimiter({
  name: 'comment',
  limit: 10,
  windowMs: 60 * 1000, // 1 minute
})

// 4. TOTP 2FA Rate Limiter: Max 3 failed attempts per 5 minutes per user/tempToken
export const totpRateLimiter = new DistributedRateLimiter({
  name: 'totp',
  limit: 3,
  windowMs: 5 * 60 * 1000, // 5 minutes
})

// 5. Reaction Rate Limiter: Max 30 reactions per 1 minute per IP
export const reactionRateLimiter = new DistributedRateLimiter({
  name: 'reaction',
  limit: 30,
  windowMs: 60 * 1000, // 1 minute
})

// 6. Photo List Read Rate Limiter: Max 240 requests per 1 minute per IP (Smooth infinite scroll)
export const photoListRateLimiter = new DistributedRateLimiter({
  name: 'photo-list',
  limit: 240,
  windowMs: 60 * 1000, // 1 minute
})

// 7. Account Lockout Rate Limiter: Max 10 failed login attempts per 15 minutes per username (Anti-Distributed Password Spraying)
export const accountLockoutRateLimiter = new DistributedRateLimiter({
  name: 'account-lockout',
  limit: 10,
  windowMs: 15 * 60 * 1000, // 15 minutes
})

// 8. Upload Rate Limiter: Max 60 upload requests per 1 minute per IP
export const uploadRateLimiter = new DistributedRateLimiter({
  name: 'upload',
  limit: 60,
  windowMs: 60 * 1000, // 1 minute
})

// 9. Telemetry Session Init Rate Limiter: Max 30 session inits per 1 minute per IP
export const telemetryInitRateLimiter = new DistributedRateLimiter({
  name: 'telemetry-init',
  limit: 30,
  windowMs: 60 * 1000, // 1 minute
})

// 10. Telemetry Location Rate Limiter: Max 30 location updates per 1 minute per IP
export const telemetryLocationRateLimiter = new DistributedRateLimiter({
  name: 'telemetry-location',
  limit: 30,
  windowMs: 60 * 1000, // 1 minute
})

// 11. Telemetry Heartbeat Ping Rate Limiter: Max 60 heartbeats per 1 minute per IP
export const telemetryPingRateLimiter = new DistributedRateLimiter({
  name: 'telemetry-ping',
  limit: 60,
  windowMs: 60 * 1000, // 1 minute
})

// 12. Telemetry Media Track Rate Limiter: Max 60 track events per 1 minute per IP
export const telemetryTrackRateLimiter = new DistributedRateLimiter({
  name: 'telemetry-track',
  limit: 60,
  windowMs: 60 * 1000, // 1 minute
})

// 13. Reverse Geocode Lookup Rate Limiter: Max 30 coordinate lookups per 1 minute per IP
export const locationRateLimiter = new DistributedRateLimiter({
  name: 'location-reverse',
  limit: 30,
  windowMs: 60 * 1000, // 1 minute
})

// 14. Photo Insights View & Share Rate Limiter: Max 60 tracking events per 1 minute per IP
export const insightsRateLimiter = new DistributedRateLimiter({
  name: 'insights',
  limit: 60,
  windowMs: 60 * 1000, // 1 minute
})

// 15. CSP Violation Report Rate Limiter: Max 30 reports per 1 minute per IP
export const cspReportRateLimiter = new DistributedRateLimiter({
  name: 'csp-report',
  limit: 30,
  windowMs: 60 * 1000, // 1 minute
})

// 16. TOTP Verification Rate Limiter: Max 5 attempts per 5 minutes per user/IP
export const totpVerifyRateLimiter = new DistributedRateLimiter({
  name: 'totp-verify',
  limit: 5,
  windowMs: 5 * 60 * 1000, // 5 minutes
})

// 17. Database Backup Export Rate Limiter: Max 3 exports per 15 minutes per user/IP
export const backupExportRateLimiter = new DistributedRateLimiter({
  name: 'backup-export',
  limit: 3,
  windowMs: 15 * 60 * 1000, // 15 minutes
})

// 18. User Password Change Rate Limiter: Max 5 attempts per 15 minutes per user/IP
export const passwordChangeRateLimiter = new DistributedRateLimiter({
  name: 'password-change',
  limit: 5,
  windowMs: 15 * 60 * 1000, // 15 minutes
})

// 19. Media Download Rate Limiter: Max 30 downloads per 1 minute per user/IP
export const mediaDownloadRateLimiter = new DistributedRateLimiter({
  name: 'media-download',
  limit: 30,
  windowMs: 60 * 1000, // 1 minute
})

// 20. User Avatar Upload Rate Limiter: Max 10 avatar updates per 10 minutes per user/IP
export const avatarUploadRateLimiter = new DistributedRateLimiter({
  name: 'avatar-upload',
  limit: 10,
  windowMs: 10 * 60 * 1000, // 10 minutes
})

// 21. TOTP Setup Rate Limiter: Max 5 setup/QR generations per 15 minutes per user/IP
export const totpSetupRateLimiter = new DistributedRateLimiter({
  name: 'totp-setup',
  limit: 5,
  windowMs: 15 * 60 * 1000, // 15 minutes
})

// 22. Photo Random Catalog Rate Limiter: Max 30 random catalog queries per 1 minute per IP (Anti-Scraping)
export const photoRandomListRateLimiter = new DistributedRateLimiter({
  name: 'photo-random-list',
  limit: 30,
  windowMs: 60 * 1000, // 1 minute
})

// 23. Photo Duplicate Detection Rate Limiter: Max 10 duplicate group scans per 5 minutes per user/IP
export const photoDuplicatesRateLimiter = new DistributedRateLimiter({
  name: 'photo-duplicates',
  limit: 10,
  windowMs: 5 * 60 * 1000, // 5 minutes
})

// 24. Sudo Mode Elevation Rate Limiter: Max 5 elevation attempts per 15 minutes per user/IP
export const sudoRateLimiter = new DistributedRateLimiter({
  name: 'sudo-elevation',
  limit: 5,
  windowMs: 15 * 60 * 1000, // 15 minutes
})

// 25. Maintenance Cron Rate Limiter: Max 5 maintenance executions per 10 minutes per IP/caller
export const cronRateLimiter = new DistributedRateLimiter({
  name: 'cron-cleanup',
  limit: 5,
  windowMs: 10 * 60 * 1000, // 10 minutes
})



