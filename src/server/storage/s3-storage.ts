import crypto from "node:crypto";
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListMultipartUploadsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type PutObjectCommandInput,
  S3Client,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import {
  type ReadBody,
  type StorageListItem,
  type StorageListResult,
  type StorageMultipartItem,
  type StorageObject,
  type StorageStrategy,
  type StorageUploadObject,
} from "@/server/storage/storage-types";
import { registerStorageStrategy } from "@/server/storage/storage-registry";
import { type Storage } from "@/server/entity/storage";
import { StorageTypeEnum } from "@/server/enums/storage-enum";
import BizError from "@/server/error/biz-error";
import { formatHttpUrl } from "@/lib/url";

// This module implements S3 storage strategy.

const s3ClientCache = new Map<string, S3Client>();
const corsConfiguredBuckets = new Set<string>();
const corsInFlight = new Map<string, Promise<void>>();

// Resolve approved origins for direct-to-bucket browser uploads
function getBucketAllowedOrigins(): string[] {
  const origins = new Set<string>();
  const addOrigin = (raw?: string) => {
    if (!raw?.trim()) return;
    try {
      const url = new URL(
        raw.includes("://") ? raw.trim() : `https://${raw.trim()}`,
      );
      origins.add(url.origin);
    } catch {}
  };

  addOrigin(process.env.APP_URL);
  addOrigin(process.env.NEXT_PUBLIC_APP_URL);
  addOrigin(process.env.NEXT_PUBLIC_SITE_URL);
  addOrigin(process.env.VERCEL_URL);
  addOrigin(process.env.VERCEL_PROJECT_PRODUCTION_URL);
  if (process.env.ALLOWED_DOMAINS) {
    process.env.ALLOWED_DOMAINS.split(",").forEach((d) => addOrigin(d));
  }
  if (process.env.NODE_ENV !== "production") {
    origins.add("http://localhost:3000");
    origins.add("http://127.0.0.1:3000");
  }
  return Array.from(origins);
}

// Ensure bucket has scoped CORS headers for direct browser PUT uploads
async function ensureBucketCors(
  client: S3Client,
  bucket: string,
): Promise<void> {
  if (corsConfiguredBuckets.has(bucket)) return;

  // Concurrent uploads to a new bucket share one PutBucketCors call instead of racing duplicates
  const pending = corsInFlight.get(bucket);
  if (pending) return pending;

  const task = applyBucketCors(client, bucket).finally(() =>
    corsInFlight.delete(bucket),
  );
  corsInFlight.set(bucket, task);
  return task;
}

async function applyBucketCors(
  client: S3Client,
  bucket: string,
): Promise<void> {
  const allowedOrigins = getBucketAllowedOrigins();
  if (allowedOrigins.length === 0) {
    return;
  }

  try {
    const { PutBucketCorsCommand } = await import("@aws-sdk/client-s3");
    await client.send(
      new PutBucketCorsCommand({
        Bucket: bucket,
        CORSConfiguration: {
          CORSRules: [
            {
              AllowedHeaders: [
                "Content-Type",
                "Content-Length",
                "Content-MD5",
                "Authorization",
                "x-amz-*",
              ],
              AllowedMethods: ["GET", "HEAD", "PUT"],
              AllowedOrigins: allowedOrigins,
              ExposeHeaders: [
                "ETag",
                "Content-Range",
                "Accept-Ranges",
                "x-amz-request-id",
              ],
              MaxAgeSeconds: 3600,
            },
          ],
        },
      }),
    );
    corsConfiguredBuckets.add(bucket);
  } catch (err) {
    console.warn(
      `[S3] Note: Could not auto-apply CORS to bucket ${bucket}:`,
      err,
    );
  }
}

class S3StorageStrategy implements StorageStrategy {
  // Created or retrieve cached S3 client based on storage configuration with HTTP/2 keep-alive.
  private createClient(storage: Storage): S3Client {
    const region = storage.region?.trim() || "auto";
    const endpoint = formatHttpUrl(storage.endpoint);
    const accessKeyId = storage.accessKey?.trim();
    const secretAccessKey = storage.secretKey?.trim();

    if (!endpoint || !accessKeyId || !secretAccessKey) {
      throw new BizError("s3.configIncomplete");
    }

    // Security: Enforce strict TLS/HTTPS for remote storage endpoints in production
    if (process.env.NODE_ENV === "production") {
      try {
        const parsedUrl = new URL(endpoint);
        const cleanHost = parsedUrl.hostname
          .toLowerCase()
          .replace(/^\[|\]$/g, "");
        const isLocalHost =
          cleanHost === "localhost" ||
          cleanHost === "127.0.0.1" ||
          cleanHost === "::1";
        if (!isLocalHost && parsedUrl.protocol !== "https:") {
          throw new BizError("s3.httpsRequiredInProduction");
        }
      } catch (err) {
        if (err instanceof BizError) throw err;
        throw new BizError("s3.invalidEndpoint");
      }
    }

    const secretHash = crypto
      .createHash("sha256")
      .update(secretAccessKey)
      .digest("hex")
      .slice(0, 16);
    const cacheKey = `${storage.storageId || "default"}_${endpoint}_${region}_${accessKeyId}_${secretHash}`;
    let client = s3ClientCache.get(cacheKey);

    if (!client) {
      client = new S3Client({
        region,
        endpoint,
        forcePathStyle: true,
        tls: endpoint.startsWith("https:"),
        credentials: {
          accessKeyId,
          secretAccessKey,
        },
      });
      s3ClientCache.set(cacheKey, client);
    }

    return client;
  }

  // Convert custom metadata items to S3 PutObject parameter.
  private buildPutOptions(metadata: string[][]) {
    const options: Partial<PutObjectCommandInput> = {};

    for (const [name, value] of metadata) {
      if (name === "Cache-Control") {
        options.CacheControl = value;
        continue;
      }

      if (name === "Content-Type") {
        options.ContentType = value;
        continue;
      }

      if (name === "Content-Disposition") {
        options.ContentDisposition = value;
        continue;
      }

      options.Metadata = {
        ...options.Metadata,
        [name]: value,
      };
    }

    return options;
  }

  // Save multiple files to S3.
  async put(files: StorageUploadObject[], storage: Storage): Promise<void> {
    const client = this.createClient(storage);
    const bucket = storage.bucket?.trim();

    if (!bucket) {
      throw new BizError("s3.bucketRequired");
    }

    for (const file of files) {
      const putOptions = file.metadata
        ? this.buildPutOptions(file.metadata)
        : {};

      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: file.key,
          Body: file.body,
          ...putOptions,
          ContentType: file.type ?? putOptions.ContentType,
        }),
      );
    }
  }

  // from S3 Read the file and convert it into a response body (supports HTTP Range for video streaming).
  async get(
    key: string,
    storage: Storage,
    range?: string,
  ): Promise<StorageObject> {
    const client = this.createClient(storage);
    const bucket = storage.bucket?.trim();

    if (!bucket) {
      throw new BizError("s3.bucketRequired");
    }

    const commandInput: { Bucket: string; Key: string; Range?: string } = {
      Bucket: bucket,
      Key: key,
    };
    if (range) {
      commandInput.Range = range;
    }

    const res = await client.send(new GetObjectCommand(commandInput));

    if (!res.Body) {
      throw new BizError("s3.readFailed");
    }

    return {
      body: res.Body as ReadBody,
      size: res.ContentLength ?? 0,
      type: res.ContentType ?? "application/octet-stream",
      contentRange: res.ContentRange,
      statusCode: range && res.ContentRange ? 206 : 200,
    };
  }

  // from S3 Delete one or more files in chunks of at most 1000 keys (S3/R2 batch ceiling).
  async delete(key: string | string[], storage: Storage): Promise<void> {
    const keys = Array.isArray(key) ? key : [key];

    if (!keys.length) {
      return;
    }

    const client = this.createClient(storage);
    const bucket = storage.bucket?.trim();

    if (!bucket) {
      throw new BizError("s3.bucketRequired");
    }

    const validKeys = Array.from(
      new Set(
        keys
          .filter((k): k is string =>
            Boolean(
              k &&
              typeof k === "string" &&
              k.trim() &&
              !k.includes("\0") &&
              !/(^|[\\/])\.\.($|[\\/])/.test(k),
            ),
          )
          .map((k) => k.trim()),
      ),
    );

    if (!validKeys.length) {
      return;
    }

    const CHUNK_SIZE = 1000;
    for (let i = 0; i < validKeys.length; i += CHUNK_SIZE) {
      const chunk = validKeys.slice(i, i + CHUNK_SIZE);
      await client.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: {
            Objects: chunk.map((item) => ({
              Key: item,
            })),
            Quiet: true,
          },
        }),
      );
    }
  }

  // Generate a presigned PutObject URL for direct-to-storage upload (S3 / Cloudflare R2, default 15 mins).
  async getPresignedPutUrl(
    key: string,
    contentType: string,
    storage: Storage,
    expiresIn = 900,
    contentLength?: number,
  ): Promise<string> {
    const client = this.createClient(storage);
    const bucket = storage.bucket?.trim();

    if (!bucket) {
      throw new BizError("s3.bucketRequired");
    }

    // Ensure bucket CORS is configured for browser direct PUT uploads
    void ensureBucketCors(client, bucket);

    // Security: Enforce tight expiration bounds between 60s and 900s (max 15 minutes) to prevent persistent upload URLs
    const clampedExpiresIn = Math.min(
      Math.max(Number(expiresIn) || 900, 60),
      900,
    );

    const putParams: PutObjectCommandInput = {
      Bucket: bucket,
      Key: key,
      ContentType: contentType,
    };

    if (
      typeof contentLength === "number" &&
      Number.isFinite(contentLength) &&
      contentLength >= 0
    ) {
      putParams.ContentLength = contentLength;
    }

    const command = new PutObjectCommand(putParams);

    const { getSignedUrl } = await import("@aws-sdk/s3-request-presigner");
    return getSignedUrl(client, command, { expiresIn: clampedExpiresIn });
  }

  // Initiate S3 / Cloudflare R2 multipart upload session and return uploadId.
  async createMultipartUpload(
    key: string,
    contentType: string,
    storage: Storage,
  ): Promise<string> {
    const client = this.createClient(storage);
    const bucket = storage.bucket?.trim();

    if (!bucket) {
      throw new BizError("s3.bucketRequired");
    }

    void ensureBucketCors(client, bucket);

    const res = await client.send(
      new CreateMultipartUploadCommand({
        Bucket: bucket,
        Key: key,
        ContentType: contentType,
      }),
    );

    if (!res.UploadId) {
      throw new BizError("s3.uploadFailed");
    }

    return res.UploadId;
  }

  // Generate presigned PUT URL for a specific part in a multipart upload (default 15 mins).
  async getPresignedPartUrl(
    key: string,
    uploadId: string,
    partNumber: number,
    storage: Storage,
    expiresIn = 900,
    contentLength?: number,
  ): Promise<string> {
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) {
      throw new BizError("param.invalid");
    }
    const boundedExpiresIn = Math.min(
      Math.max(Number(expiresIn) || 900, 60),
      900,
    );
    const client = this.createClient(storage);
    const bucket = storage.bucket?.trim();

    if (!bucket) {
      throw new BizError("s3.bucketRequired");
    }

    const command = new UploadPartCommand({
      Bucket: bucket,
      Key: key,
      UploadId: uploadId,
      PartNumber: partNumber,
      ...(typeof contentLength === "number" &&
      Number.isFinite(contentLength) &&
      contentLength > 0
        ? { ContentLength: contentLength }
        : {}),
    });

    const { getSignedUrl } = await import("@aws-sdk/s3-request-presigner");
    return getSignedUrl(client, command, { expiresIn: boundedExpiresIn });
  }

  // Finalize S3 / Cloudflare R2 multipart upload by assembling all uploaded parts.
  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: { PartNumber: number; ETag: string }[],
    storage: Storage,
  ): Promise<void> {
    const client = this.createClient(storage);
    const bucket = storage.bucket?.trim();

    if (!bucket) {
      throw new BizError("s3.bucketRequired");
    }

    // S3 requires parts to be strictly sorted by PartNumber ascending
    const sortedParts = [...parts].sort((a, b) => a.PartNumber - b.PartNumber);

    await client.send(
      new CompleteMultipartUploadCommand({
        Bucket: bucket,
        Key: key,
        UploadId: uploadId,
        MultipartUpload: {
          Parts: sortedParts,
        },
      }),
    );
  }

  // Abort S3 / Cloudflare R2 multipart upload session and release incomplete parts.
  async abortMultipartUpload(
    key: string,
    uploadId: string,
    storage: Storage,
  ): Promise<void> {
    const client = this.createClient(storage);
    const bucket = storage.bucket?.trim();

    if (!bucket) {
      throw new BizError("s3.bucketRequired");
    }

    await client.send(
      new AbortMultipartUploadCommand({
        Bucket: bucket,
        Key: key,
        UploadId: uploadId,
      }),
    );
  }

  // List objects in S3 / Cloudflare R2 bucket with pagination.
  async listObjects(
    storage: Storage,
    prefix = "",
    continuationToken?: string,
    maxKeys = 1000,
  ): Promise<StorageListResult> {
    const client = this.createClient(storage);
    const bucket = storage.bucket?.trim();

    if (!bucket) {
      throw new BizError("s3.bucketRequired");
    }

    const res = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix || undefined,
        ContinuationToken: continuationToken || undefined,
        MaxKeys: maxKeys,
      }),
    );

    const items: StorageListItem[] = (res.Contents || [])
      .map((item) => ({
        key: item.Key || "",
        size: item.Size || 0,
        lastModified: item.LastModified,
        etag: item.ETag,
      }))
      .filter((i) => !!i.key);

    return {
      items,
      nextContinuationToken: res.NextContinuationToken,
      isTruncated: !!res.IsTruncated,
    };
  }

  // List incomplete / pending multipart uploads in S3 / Cloudflare R2 bucket.
  async listMultipartUploads(
    storage: Storage,
  ): Promise<StorageMultipartItem[]> {
    const client = this.createClient(storage);
    const bucket = storage.bucket?.trim();

    if (!bucket) {
      throw new BizError("s3.bucketRequired");
    }

    try {
      const res = await client.send(
        new ListMultipartUploadsCommand({
          Bucket: bucket,
        }),
      );

      return (res.Uploads || [])
        .map((u) => ({
          key: u.Key || "",
          uploadId: u.UploadId || "",
          initiated: u.Initiated,
        }))
        .filter((u) => !!u.key && !!u.uploadId);
    } catch (err) {
      console.warn(
        "[S3] ListMultipartUploads failed or not supported by provider:",
        err,
      );
      return [];
    }
  }

  // Check if an object exists in S3 / Cloudflare R2 and retrieve size/type.
  async head(
    key: string,
    storage: Storage,
  ): Promise<{
    exists: boolean;
    size?: number;
    contentType?: string;
    metadata?: Record<string, string>;
  }> {
    const client = this.createClient(storage);
    const bucket = storage.bucket?.trim();

    if (!bucket) {
      throw new BizError("s3.bucketRequired");
    }

    try {
      const res = await client.send(
        new HeadObjectCommand({
          Bucket: bucket,
          Key: key,
        }),
      );

      return {
        exists: true,
        size: res.ContentLength,
        contentType: res.ContentType,
        metadata: res.Metadata,
      };
    } catch (err: unknown) {
      const errorObj = err as {
        name?: string;
        $metadata?: { httpStatusCode?: number };
      };
      if (
        errorObj?.name === "NotFound" ||
        errorObj?.$metadata?.httpStatusCode === 404
      ) {
        return { exists: false };
      }
      throw err;
    }
  }
}

registerStorageStrategy(StorageTypeEnum.S3, () => new S3StorageStrategy());

export function clearS3ClientCache(): void {
  s3ClientCache.clear();
  corsConfiguredBuckets.clear();
  corsInFlight.clear();
}

export { S3StorageStrategy };
