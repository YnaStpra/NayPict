import { and, eq, isNotNull, lte } from "drizzle-orm";
import { cacheTab } from "@/server/entity/cache";
import { orm } from "@/server/infra/db";

// This module encapsulates cache reading and writing, supporting Upstash Redis REST API with seamless fallback to database cache.

export type CacheSetOptions = {
  // ttl Cache expiration time in seconds
  ttl?: number;
};

// Lightweight HTTP REST client for Upstash Redis in serverless / edge environments.
class UpstashRedisClient {
  private readonly url: string;
  private readonly token: string;

  constructor(url: string, token: string) {
    this.url = url.replace(/\/$/, "");
    this.token = token;
  }

  async commandDetailed<T = unknown>(
    cmd: (string | number)[],
  ): Promise<{ ok: boolean; result: T | null }> {
    try {
      const res = await fetch(`${this.url}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(cmd),
        signal: AbortSignal.timeout(3000),
      });

      if (!res.ok) {
        return { ok: false, result: null };
      }

      const json = (await res.json()) as { result?: T; error?: string };
      if (json.error) {
        return { ok: false, result: null };
      }

      return { ok: true, result: json.result ?? null };
    } catch {
      return { ok: false, result: null };
    }
  }

  async command<T = unknown>(cmd: (string | number)[]): Promise<T | null> {
    const res = await this.commandDetailed<T>(cmd);
    return res.ok ? res.result : null;
  }

  async pipeline(cmds: (string | number)[][]): Promise<any[] | null> {
    try {
      const res = await fetch(`${this.url}/pipeline`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(cmds),
        signal: AbortSignal.timeout(3000),
      });

      if (!res.ok) return null;
      const json = (await res.json()) as { result?: any; error?: string }[];
      return json.map((r) => r.result);
    } catch {
      return null;
    }
  }
}

const upstashUrl =
  process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const upstashToken =
  process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
const redisClient =
  upstashUrl && upstashToken
    ? new UpstashRedisClient(upstashUrl, upstashToken)
    : null;

// Database-backed cache implementation (Neon PostgreSQL / SQLite cacheTab).
const dbCache = {
  // write cache, same key then cover.
  async set(
    key: string,
    data: unknown,
    options?: CacheSetOptions,
  ): Promise<void> {
    const value = JSON.stringify(data);
    const expireTime = options?.ttl
      ? Math.floor(Date.now() / 1000) + options.ttl
      : null;

    await orm
      .insert(cacheTab)
      .values({
        key,
        value,
        expireTime,
      })
      .onConflictDoUpdate({
        target: cacheTab.key,
        set: {
          value,
          expireTime,
        },
      });
  },

  // Atomic insert-if-absent for replay and single-use locks.
  async setNx(
    key: string,
    data: unknown,
    options?: CacheSetOptions,
  ): Promise<boolean> {
    const now = Math.floor(Date.now() / 1000);
    const value = JSON.stringify(data);
    const expireTime = options?.ttl ? now + options.ttl : null;

    await orm
      .delete(cacheTab)
      .where(
        and(
          eq(cacheTab.key, key),
          isNotNull(cacheTab.expireTime),
          lte(cacheTab.expireTime, now),
        ),
      );

    const inserted = await orm
      .insert(cacheTab)
      .values({ key, value, expireTime })
      .onConflictDoNothing({ target: cacheTab.key })
      .returning({ key: cacheTab.key });

    return inserted.length > 0;
  },

  // read cache, delete and return null when expired.
  async get<T>(key: string): Promise<T | null> {
    const [row] = await orm
      .select()
      .from(cacheTab)
      .where(eq(cacheTab.key, key))
      .limit(1);

    if (!row) {
      return null;
    }

    if (
      row.expireTime != null &&
      row.expireTime <= Math.floor(Date.now() / 1000)
    ) {
      await dbCache.delete(key);
      return null;
    }

    return JSON.parse(row.value) as T;
  },

  // Delete cache.
  async delete(key: string): Promise<void> {
    await orm.delete(cacheTab).where(eq(cacheTab.key, key));
  },

  async deleteIfValue(key: string, value: unknown): Promise<boolean> {
    const serialized = JSON.stringify(value);
    const deleted = await orm
      .delete(cacheTab)
      .where(and(eq(cacheTab.key, key), eq(cacheTab.value, serialized)))
      .returning({ key: cacheTab.key });
    return deleted.length > 0;
  },

  // Delete all expired caches.
  async clearExpired(): Promise<void> {
    const now = Math.floor(Date.now() / 1000);

    await orm
      .delete(cacheTab)
      .where(
        and(isNotNull(cacheTab.expireTime), lte(cacheTab.expireTime, now)),
      );
  },
};

const cache = {
  // Write cache with optional TTL.
  async set(
    key: string,
    data: unknown,
    options?: CacheSetOptions,
  ): Promise<void> {
    if (redisClient) {
      const payload = JSON.stringify(data);
      const cmd: (string | number)[] = options?.ttl
        ? ["SET", key, payload, "EX", options.ttl]
        : ["SET", key, payload];
      const res = await redisClient.commandDetailed(cmd);
      if (res.ok && res.result !== null) return;
      // Prevent stale Redis state if write failed and falls through to PostgreSQL
      await redisClient.command(["DEL", key]).catch(() => null);
    }

    return dbCache.set(key, data, options);
  },

  // Atomically set key only if absent (returns true if acquired, false if already present or store errored).
  async setNx(
    key: string,
    data: unknown,
    options?: CacheSetOptions,
  ): Promise<boolean> {
    if (redisClient) {
      const payload = JSON.stringify(data);
      const cmd: (string | number)[] = options?.ttl
        ? ["SET", key, payload, "EX", options.ttl, "NX"]
        : ["SET", key, payload, "NX"];
      const res = await redisClient.commandDetailed<string>(cmd);
      if (res.ok) {
        return res.result === "OK";
      }
    }

    return dbCache.setNx(key, data, options);
  },

  // Read cache with auto-deserialization.
  async get<T>(key: string): Promise<T | null> {
    if (redisClient) {
      const res = await redisClient.commandDetailed<string>(["GET", key]);
      if (res.ok && res.result !== null) {
        try {
          return JSON.parse(res.result) as T;
        } catch {
          return res.result as unknown as T;
        }
      }
      if (res.ok && res.result === null) {
        // Check DB cache only if Redis key is absent (covers fallback writes during prior Redis blips)
        return dbCache.get<T>(key);
      }
    }

    return dbCache.get<T>(key);
  },

  // Delete cache entry by key.
  async delete(key: string): Promise<void> {
    if (redisClient) {
      await redisClient.command(["DEL", key]);
    }
    return dbCache.delete(key);
  },

  async deleteIfValue(key: string, value: unknown): Promise<boolean> {
    if (redisClient) {
      const serialized = JSON.stringify(value);
      const result = await redisClient.command<number>([
        "EVAL",
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
        1,
        key,
        serialized,
      ]);
      if (result !== null) return result === 1;
    }
    return dbCache.deleteIfValue(key, value);
  },

  // Delete all expired caches.
  async clearExpired(): Promise<void> {
    return dbCache.clearExpired();
  },
};

export { cache, redisClient, UpstashRedisClient };
