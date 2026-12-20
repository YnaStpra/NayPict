import { type Storage } from "@/server/entity/storage";
import { StorageStatusEnum } from "@/server/enums/storage-enum";
import BizError from "@/server/error/biz-error";
import { storageService } from "@/server/service/storage-service";
import "@/server/storage/s3-storage";
import { resolveStorageStrategy } from "@/server/storage/storage-registry";
import {
  type StorageListResult,
  type StorageMultipartItem,
  type StorageObject,
  type StorageStrategy,
  type StorageUploadObject,
} from "@/server/storage/storage-types";

// This module selects storage implementations based on policy (Cloudflare R2 via S3-compatible API).

// According to storage id Query available storage configurations with resilient multi-tier fallback.
async function getStorage(storageId: string): Promise<Storage> {
  const cleanId = storageId?.trim();
  let storageList = await storageService.getStorageList();
  let fileStorage = cleanId
    ? storageList.find((item) => item.storageId === cleanId)
    : undefined;

  // 1. If not found in cached list and cleanId is provided, force-refresh from database
  if (!fileStorage && cleanId) {
    storageList = await storageService.getStorageList(true);
    fileStorage = storageList.find((item) => item.storageId === cleanId);
  }

  // 2. If still not found, check database directly by storageId
  if (!fileStorage && cleanId) {
    const directStorage = await storageService.getStorageById(cleanId);
    if (directStorage) {
      fileStorage = directStorage;
    }
  }

  // 3. Fail-Closed: If a specific storageId was explicitly supplied but not found, reject immediately
  if (!fileStorage && cleanId) {
    throw new BizError("storage.notFound");
  }

  // 4. Default fallback: only use primary storage if no storageId was specified at all
  if (!fileStorage && !cleanId && storageList.length > 0) {
    fileStorage = storageList[0];
  }

  if (!fileStorage) {
    throw new BizError("storage.notFound");
  }

  return fileStorage;
}

// Verify storage is available; throw if disabled.
function assertStorageEnabled(fileStorage: Storage) {
  if (fileStorage.status === StorageStatusEnum.DISABLE) {
    throw new BizError("storage.disabled");
  }
}

// Create a storage strategy instance based on storage type; return null for invalid types in delete scenarios.
function createStorageStrategy(
  storage: Storage,
  skipInvalid = false,
): StorageStrategy | null {
  const strategy = resolveStorageStrategy(storage.type);

  if (!strategy) {
    if (skipInvalid) {
      return null;
    }

    throw new Error("Invalid storage type");
  }

  return strategy();
}

const storage = {
  // According to storage id, query configuration, select strategy, and save multiple files.
  async put(files: StorageUploadObject[], storageId: string): Promise<void> {
    const fileStorage = await getStorage(storageId);
    assertStorageEnabled(fileStorage);
    return createStorageStrategy(fileStorage)!.put(files, fileStorage);
  },

  // According to storage id, query configuration, select strategy, and read the file (supports HTTP range).
  async get(
    key: string,
    storageId: string,
    range?: string,
  ): Promise<StorageObject> {
    const fileStorage = await getStorage(storageId);
    assertStorageEnabled(fileStorage);
    return createStorageStrategy(fileStorage)!.get(key, fileStorage, range);
  },

  // According to storage id, query configuration, choose strategy, and delete files; invalid types are skipped.
  async delete(key: string | string[], storageId: string): Promise<void> {
    const fileStorage = await getStorage(storageId);
    const strategy = createStorageStrategy(fileStorage, true);

    if (!strategy) {
      return;
    }

    return strategy.delete(key, fileStorage);
  },

  // According to storage id, query configuration, and generate presigned PutObject URL.
  async getPresignedPutUrl(
    key: string,
    contentType: string,
    storageId: string,
    contentLength?: number,
  ): Promise<string> {
    const fileStorage = await getStorage(storageId);
    assertStorageEnabled(fileStorage);
    const strategy = createStorageStrategy(fileStorage)!;

    if (strategy.getPresignedPutUrl) {
      return strategy.getPresignedPutUrl(
        key,
        contentType,
        fileStorage,
        undefined,
        contentLength,
      );
    }

    throw new BizError("storage.presignNotSupported");
  },

  // Initiate S3 / Cloudflare R2 multipart upload session.
  async createMultipartUpload(
    key: string,
    contentType: string,
    storageId: string,
  ): Promise<string> {
    const fileStorage = await getStorage(storageId);
    assertStorageEnabled(fileStorage);
    const strategy = createStorageStrategy(fileStorage)!;

    if (strategy.createMultipartUpload) {
      return strategy.createMultipartUpload(key, contentType, fileStorage);
    }

    throw new BizError("storage.presignNotSupported");
  },

  // Generate presigned PUT URL for a specific part in a multipart upload.
  async getPresignedPartUrl(
    key: string,
    uploadId: string,
    partNumber: number,
    storageId: string,
  ): Promise<string> {
    const fileStorage = await getStorage(storageId);
    assertStorageEnabled(fileStorage);
    const strategy = createStorageStrategy(fileStorage)!;

    if (strategy.getPresignedPartUrl) {
      return strategy.getPresignedPartUrl(
        key,
        uploadId,
        partNumber,
        fileStorage,
      );
    }

    throw new BizError("storage.presignNotSupported");
  },

  // Finalize multipart upload session by assembling all parts.
  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: { PartNumber: number; ETag: string }[],
    storageId: string,
  ): Promise<void> {
    const fileStorage = await getStorage(storageId);
    assertStorageEnabled(fileStorage);
    const strategy = createStorageStrategy(fileStorage)!;

    if (strategy.completeMultipartUpload) {
      return strategy.completeMultipartUpload(
        key,
        uploadId,
        parts,
        fileStorage,
      );
    }

    throw new BizError("storage.presignNotSupported");
  },

  // Abort multipart upload session.
  async abortMultipartUpload(
    key: string,
    uploadId: string,
    storageId: string,
  ): Promise<void> {
    const fileStorage = await getStorage(storageId);
    assertStorageEnabled(fileStorage);
    const strategy = createStorageStrategy(fileStorage)!;

    if (strategy.abortMultipartUpload) {
      return strategy.abortMultipartUpload(key, uploadId, fileStorage);
    }

    throw new BizError("storage.presignNotSupported");
  },

  // List objects from storage provider with pagination.
  async listObjects(
    storageId: string,
    prefix = "",
    continuationToken?: string,
    maxKeys = 1000,
  ): Promise<StorageListResult> {
    const fileStorage = await getStorage(storageId);
    assertStorageEnabled(fileStorage);
    const strategy = createStorageStrategy(fileStorage)!;

    if (strategy.listObjects) {
      return strategy.listObjects(
        fileStorage,
        prefix,
        continuationToken,
        maxKeys,
      );
    }

    return { items: [], isTruncated: false };
  },

  // List incomplete multipart uploads from storage provider.
  async listMultipartUploads(
    storageId: string,
  ): Promise<StorageMultipartItem[]> {
    const fileStorage = await getStorage(storageId);
    assertStorageEnabled(fileStorage);
    const strategy = createStorageStrategy(fileStorage)!;

    if (strategy.listMultipartUploads) {
      return strategy.listMultipartUploads(fileStorage);
    }

    return [];
  },

  // Check if an object exists in storage and return metadata.
  async head(
    key: string,
    storageId: string,
  ): Promise<{
    exists: boolean;
    size?: number;
    contentType?: string;
    metadata?: Record<string, string>;
  }> {
    const fileStorage = await getStorage(storageId);
    assertStorageEnabled(fileStorage);
    const strategy = createStorageStrategy(fileStorage)!;

    if (strategy.head) {
      return strategy.head(key, fileStorage);
    }

    return { exists: false };
  },
};

export { storage };
export { registerStorageStrategy } from "@/server/storage/storage-registry";
export type {
  ReadBody,
  StorageListItem,
  StorageListResult,
  StorageMultipartItem,
  StorageObject,
  StorageStrategy,
  StorageUploadObject,
} from "@/server/storage/storage-types";
