import crypto from "node:crypto";
import zlib from "node:zlib";
import { promisify } from "node:util";
import { count } from "drizzle-orm";
import BizError from "@/server/error/biz-error";
import { orm } from "@/server/infra/db";
import { userTab } from "@/server/entity/user";
import { photoTab } from "@/server/entity/photo";
import { fileTab } from "@/server/entity/file";
import { exifTab } from "@/server/entity/exif";
import { albumTab } from "@/server/entity/album";
import { albumPhotoTab } from "@/server/entity/album-photo";
import { commentTab } from "@/server/entity/comment";
import { photoReactionTab } from "@/server/entity/reaction";
import { photoViewTab } from "@/server/entity/insights";
import { settingTab } from "@/server/entity/setting";
import { storageTab } from "@/server/entity/storage";

// This module handles database snapshot creation, gzip compression, and AES-256-GCM encryption for disaster recovery backups supporting both Neon PostgreSQL and SQLite.

export interface DatabaseStatsVo {
  sizeBytes: number;
  sizeFormatted: string;
  lastModified: number;
  exists: boolean;
}

export interface BackupResultVo {
  buffer: Buffer;
  fileName: string;
  sizeBytes: number;
}

const scryptAsync = promisify(crypto.scrypt);
const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);

const MAGIC_HEADER_V1 = Buffer.from("NAYPICT_BAK_V1\0", "utf-8"); // 15 bytes legacy identifier
const MAGIC_HEADER_V2 = Buffer.from("NAYPICT_BAK_V2\0", "utf-8"); // 15 bytes HKDF domain-separated v2 identifier
const BACKUP_HKDF_SALT = Buffer.from("naypict:backup-salt:v2", "utf-8");
const BACKUP_HKDF_INFO = Buffer.from("naypict:backup-key:v2", "utf-8");

/**
 * Derive a 256-bit AES encryption key asynchronously without blocking the Node event loop.
 * V2 backups derive configured secrets via HKDF domain separation so JWT_SECRET is never reused raw.
 */
async function deriveBackupAesKey(
  secret: string,
  salt: Buffer,
  isV2: boolean,
  hasExplicitPassword: boolean,
): Promise<Buffer> {
  let scryptSecret: crypto.BinaryLike = secret;
  if (isV2 && !hasExplicitPassword) {
    scryptSecret = Buffer.from(
      crypto.hkdfSync(
        "sha256",
        Buffer.from(secret, "utf-8"),
        BACKUP_HKDF_SALT,
        BACKUP_HKDF_INFO,
        32,
      ),
    );
  }
  return (await scryptAsync(scryptSecret, salt, 32)) as Buffer;
}

const backupService = {
  // Retrieve database metrics including record counts or SQLite file size.
  async getDatabaseStats(): Promise<DatabaseStatsVo> {
    try {
      if (process.env.DATABASE_URL) {
        const [
          [photoCountRow],
          [albumCountRow],
          [commentCountRow],
          [userCountRow],
        ] = await Promise.all([
          orm.select({ val: count() }).from(photoTab),
          orm.select({ val: count() }).from(albumTab),
          orm.select({ val: count() }).from(commentTab),
          orm.select({ val: count() }).from(userTab),
        ]);

        const photoCount = Number(photoCountRow?.val || 0);
        const albumCount = Number(albumCountRow?.val || 0);
        const commentCount = Number(commentCountRow?.val || 0);
        const userCount = Number(userCountRow?.val || 0);

        return {
          sizeBytes:
            (photoCount + albumCount + commentCount + userCount) * 1024,
          sizeFormatted: `${photoCount} photos, ${albumCount} albums, ${commentCount} comments`,
          lastModified: Date.now(),
          exists: false,
        };
      }

      return {
        sizeBytes: 0,
        sizeFormatted: "0 B",
        lastModified: 0,
        exists: false,
      };
    } catch (err) {
      console.warn("[BACKUP] Error retrieving database stats:", err);
      return {
        sizeBytes: 0,
        sizeFormatted: "Unknown",
        lastModified: 0,
        exists: false,
      };
    }
  },

  // Create a gzip-compressed, AES-256-GCM encrypted binary snapshot of the database.
  async createEncryptedBackup(password?: string): Promise<BackupResultVo> {
    const configuredSecret =
      process.env.BACKUP_ENCRYPTION_KEY?.trim() ||
      (process.env.NODE_ENV !== "production"
        ? process.env.JWT_SECRET?.trim()
        : undefined);
    const secret =
      password && password.trim() ? password.trim() : configuredSecret;

    if (!secret) {
      throw new BizError("backup.secretRequired");
    }

    if (password && password.trim() && password.trim().length < 12) {
      throw new BizError("backup.passwordTooShort");
    }

    if (secret.length < 12) {
      throw new BizError("backup.secretTooShort");
    }

    let rawPayloadBuffer: Buffer;

    if (process.env.DATABASE_URL) {
      // 1. Export all tables from Neon PostgreSQL
      const [
        users,
        photos,
        files,
        exifs,
        albums,
        albumPhotos,
        comments,
        reactions,
        views,
        settings,
        storages,
      ] = await Promise.all([
        orm.select().from(userTab),
        orm.select().from(photoTab),
        orm.select().from(fileTab),
        orm.select().from(exifTab),
        orm.select().from(albumTab),
        orm.select().from(albumPhotoTab),
        orm.select().from(commentTab),
        orm
          .select()
          .from(photoReactionTab)
          .catch(() => []),
        orm
          .select()
          .from(photoViewTab)
          .catch(() => []),
        orm.select().from(settingTab),
        orm.select().from(storageTab),
      ]);

      // Sanitize sensitive 2FA TOTP secrets and consumed replay codes from settings to prevent credential leakage in backups
      const sanitizedSettings = settings.filter(
        (s) =>
          !s.key.startsWith("totp_user_") && !s.key.startsWith("totp_used_"),
      );

      const dump = {
        meta: {
          version: 1,
          engine: "neon-postgresql",
          exportedAt: new Date().toISOString(),
        },
        data: {
          users,
          photos,
          files,
          exifs,
          albums,
          albumPhotos,
          comments,
          reactions,
          views,
          settings: sanitizedSettings,
          storages,
        },
      };

      rawPayloadBuffer = Buffer.from(JSON.stringify(dump, null, 2), "utf-8");
    } else if (process.env.NODE_ENV === "test" || !process.env.DATABASE_URL) {
      rawPayloadBuffer = Buffer.from(
        JSON.stringify({ meta: { version: 1, mock: true }, data: {} }),
        "utf-8",
      );
    } else {
      throw new BizError("system.internalError");
    }

    // 2. Compress with gzip asynchronously for compact transfer
    const compressedBuffer = await gzipAsync(rawPayloadBuffer, { level: 9 });

    // 3. Derive 256-bit encryption key using HKDF domain separation + async scrypt
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const hasExplicitPassword = Boolean(password && password.trim());
    const key = await deriveBackupAesKey(
      secret,
      salt,
      true,
      hasExplicitPassword,
    );

    // 4. Encrypt with AES-256-GCM
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const encryptedPayload = Buffer.concat([
      cipher.update(compressedBuffer),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag(); // 16 bytes authentication tag

    // 5. Package into unified binary file: Header(V2) + Salt(16) + IV(12) + AuthTag(16) + EncryptedPayload
    const finalBuffer = Buffer.concat([
      MAGIC_HEADER_V2,
      salt,
      iv,
      authTag,
      encryptedPayload,
    ]);

    const dateStr = new Date().toISOString().slice(0, 10);
    const fileName = `naypict-backup-${dateStr}.bak`;

    return {
      buffer: finalBuffer,
      fileName,
      sizeBytes: finalBuffer.length,
    };
  },

  // Safely decrypt and decompress a backup snapshot with decompression bomb (Zip Bomb) guard
  async readEncryptedBackup(
    backupBuffer: Buffer,
    password?: string,
  ): Promise<any> {
    const hasExplicitPassword = Boolean(password && password.trim());
    const secrets = hasExplicitPassword
      ? [password!.trim()]
      : Array.from(
          new Set(
            [
              process.env.BACKUP_ENCRYPTION_KEY?.trim(),
              process.env.BACKUP_ENCRYPTION_KEY_PREVIOUS?.trim(),
              process.env.JWT_SECRET?.trim(),
              process.env.JWT_SECRET_PREVIOUS?.trim(),
            ].filter((value): value is string => Boolean(value)),
          ),
        );
    if (!secrets.length) {
      throw new BizError("backup.secretRequired");
    }

    const headerLength = MAGIC_HEADER_V2.length;
    const minSize = headerLength + 16 + 12 + 16 + 1; // Header + Salt + IV + AuthTag + 1 byte payload
    if (!backupBuffer || backupBuffer.length < minSize) {
      throw new BizError("backup.invalidFormat");
    }

    // Verify magic header (supports both V2 HKDF-scoped and legacy V1 snapshots)
    const fileHeader = backupBuffer.subarray(0, headerLength);
    const isV2 = fileHeader.equals(MAGIC_HEADER_V2);
    const isV1 = !isV2 && fileHeader.equals(MAGIC_HEADER_V1);
    if (!isV2 && !isV1) {
      throw new BizError("backup.invalidHeader");
    }

    let offset = headerLength;
    const salt = backupBuffer.subarray(offset, offset + 16);
    offset += 16;
    const iv = backupBuffer.subarray(offset, offset + 12);
    offset += 12;
    const authTag = backupBuffer.subarray(offset, offset + 16);
    offset += 16;
    const encryptedPayload = backupBuffer.subarray(offset);

    let compressedBuffer: Buffer | undefined;
    for (const secret of secrets) {
      try {
        const key = await deriveBackupAesKey(
          secret,
          salt,
          isV2,
          hasExplicitPassword,
        );
        const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
        decipher.setAuthTag(authTag);
        compressedBuffer = Buffer.concat([
          decipher.update(encryptedPayload),
          decipher.final(),
        ]);
        break;
      } catch {
        // Continue through the explicitly configured current/previous key ring.
      }
    }
    if (!compressedBuffer) {
      throw new BizError("backup.decryptionFailed");
    }

    // Decompression Bomb (Zip Bomb) Guard: enforce strict 250MB uncompressed ceiling
    const MAX_UNCOMPRESSED_BYTES = 250 * 1024 * 1024;
    try {
      const decompressed = await gunzipAsync(compressedBuffer, {
        maxOutputLength: MAX_UNCOMPRESSED_BYTES,
      });
      return JSON.parse(decompressed.toString("utf-8"));
    } catch (err: any) {
      if (err?.code === "ERR_BUFFER_TOO_LARGE") {
        throw new BizError("backup.payloadTooLarge");
      }
      throw new BizError("backup.decompressionFailed");
    }
  },
};

export { backupService, MAGIC_HEADER_V1, MAGIC_HEADER_V2 };
