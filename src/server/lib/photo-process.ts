import sharp from "sharp";
import { rgbaToThumbHash } from "thumbhash";
import BizError from "@/server/error/biz-error";
import crypto from "node:crypto";
import { cache, redisClient } from "@/server/infra/cache";
import { validateImageDimensions } from "@/server/lib/upload-policy";
// This module is responsible for multi-resolution image derivative processing, lossless/near-lossless original compression, and ThumbHash generation.

export const SHARP_SECURITY_OPTIONS = {
  limitInputPixels: 268402689, // ~16384 x 16384 max pixels to defend against decompression bombs (Pixel Flood)
  failOnError: false,
};

const configuredConcurrency = Number(process.env.IMAGE_PROCESSING_CONCURRENCY);
export const IMAGE_PROCESSING_CONCURRENCY = Number.isInteger(
  configuredConcurrency,
)
  ? Math.min(4, Math.max(1, configuredConcurrency))
  : 2;

let activeImageProcessing = 0;
const imageProcessingWaiters: Array<() => void> = [];

async function acquireImageProcessingSlot(): Promise<() => void> {
  const release = () => {
    const next = imageProcessingWaiters.shift();
    if (next) {
      next();
    } else {
      activeImageProcessing -= 1;
    }
  };

  if (activeImageProcessing < IMAGE_PROCESSING_CONCURRENCY) {
    activeImageProcessing += 1;
    return release;
  }

  await new Promise<void>((resolve) => imageProcessingWaiters.push(resolve));
  return release;
}

export interface ProcessedPhotoImages {
  previewBuffer: Buffer;
  thumbnailBuffer: Buffer;
  thumbnailType: string;
  mediumBuffer?: Buffer;
  optimizedOriginalBuffer: Buffer;
  optimizedOriginalType: string;
  optimizedOriginalSize: number;
  width: number;
  height: number;
  thumbHash: string;
}

/**
 * Optimizes the original photo buffer to trim down file size while preserving 100% visual quality.
 * Employs MozJPEG trellis quantization for JPEG, effort 8 level 9 for PNG, and high-efficiency WebP/AVIF.
 * Returns the smaller of the optimized buffer and the original buffer.
 */
export async function optimizeOriginalBuffer(
  orientedBuffer: Buffer,
  rawBuffer: Buffer,
  mimeType?: string,
): Promise<{ buffer: Buffer; type: string; size: number }> {
  try {
    const metadata = await sharp(
      orientedBuffer,
      SHARP_SECURITY_OPTIONS,
    ).metadata();
    const format = (metadata.format ?? "").toLowerCase();

    let optimized: Buffer | null = null;
    let outType = mimeType || "image/jpeg";

    if (
      format === "jpeg" ||
      format === "jpg" ||
      mimeType === "image/jpeg" ||
      mimeType === "image/jpg"
    ) {
      outType = "image/jpeg";
      optimized = await sharp(orientedBuffer, SHARP_SECURITY_OPTIONS)
        .jpeg({
          quality: 90, // Pristine visual quality (near lossless), preserves high dynamic range and subtle gradients
          mozjpeg: true, // MozJPEG advanced trellis quantization & arithmetic scan optimization
          progressive: true,
          optimizeScans: true,
          trellisQuantisation: true,
          overshootDeringing: true,
        })
        .toBuffer();
    } else if (format === "png" || mimeType === "image/png") {
      outType = "image/png";
      optimized = await sharp(orientedBuffer, SHARP_SECURITY_OPTIONS)
        .png({
          compressionLevel: 9,
          effort: 8,
          adaptiveFiltering: true,
        })
        .toBuffer();
    } else if (format === "webp" || mimeType === "image/webp") {
      outType = "image/webp";
      optimized = await sharp(orientedBuffer, SHARP_SECURITY_OPTIONS)
        .webp({
          quality: 90,
          effort: 6,
          smartSubsample: true,
        })
        .toBuffer();
    } else if (format === "avif" || mimeType === "image/avif") {
      outType = "image/avif";
      optimized = await sharp(orientedBuffer, SHARP_SECURITY_OPTIONS)
        .avif({
          quality: 90,
          effort: 6,
        })
        .toBuffer();
    } else if (
      format === "tiff" ||
      format === "heic" ||
      format === "heif" ||
      format === "bmp"
    ) {
      // Convert raw/uncompressed desktop raster formats to pristine 92% MozJPEG
      outType = "image/jpeg";
      optimized = await sharp(orientedBuffer, SHARP_SECURITY_OPTIONS)
        .jpeg({
          quality: 92,
          mozjpeg: true,
          progressive: true,
        })
        .toBuffer();
    }

    // Strictly adopt optimized buffer only if it reduces file size
    if (optimized && optimized.length < rawBuffer.length) {
      return {
        buffer: optimized,
        type: outType,
        size: optimized.length,
      };
    }
  } catch (err) {
    console.warn(
      "[PHOTO-PROCESS] Image optimization fallback to raw buffer:",
      err,
    );
  }

  return {
    buffer: rawBuffer,
    type: mimeType || "image/jpeg",
    size: rawBuffer.length,
  };
}

// Use sharp to generate multi-resolution derivatives (2560w preview, 1280w medium, 480w thumbnail), AVIF/WebP encoding, and thumbHash metadata.
export async function processPhotoImages(
  buffer: Buffer,
  mimeType?: string,
): Promise<ProcessedPhotoImages> {
  const releaseSlot = await acquireImageProcessingSlot();
  const checksum = crypto.createHash("sha256").update(buffer).digest("hex");
  const lockKey = `image-processing:${checksum}`;
  const lockToken = crypto.randomUUID();
  let lockAcquired = false;
  try {
    if (redisClient || process.env.DATABASE_URL) {
      for (let attempt = 0; attempt < 40; attempt++) {
        lockAcquired = await cache.setNx(lockKey, lockToken, { ttl: 300 });
        if (lockAcquired) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      if (!lockAcquired) {
        throw new BizError("photo.processingBusy", 429);
      }
    }
    const sourceMetadata = await sharp(
      buffer,
      SHARP_SECURITY_OPTIONS,
    ).metadata();
    if (
      !validateImageDimensions(
        sourceMetadata.width ?? 0,
        sourceMetadata.height ?? 0,
      )
    ) {
      throw new BizError("photo.imageDimensionsExceeded", 400);
    }

    // Respect EXIF Orientation to straighten pixels, avoiding preview/thumbnail orientation mismatch.
    const orientedBuffer = await sharp(buffer, SHARP_SECURITY_OPTIONS)
      .autoOrient()
      .toBuffer();
    const metadata = await sharp(
      orientedBuffer,
      SHARP_SECURITY_OPTIONS,
    ).metadata();
    const width = metadata.width ?? 0;
    const height = metadata.height ?? 0;

    if (width <= 0 || height <= 0) {
      throw new BizError("photo.invalidImage");
    }
    if (!validateImageDimensions(width, height)) {
      throw new BizError("photo.imageDimensionsExceeded", 400);
    }

    // 1. Optimize original photo buffer (cuts file size without perceptual loss)
    const optimizedOriginal = await optimizeOriginalBuffer(
      orientedBuffer,
      buffer,
      mimeType,
    );

    // 2. High-fidelity desktop lightbox preview (2560px max bound with progressive MozJPEG)
    const previewBuffer = await sharp(orientedBuffer, SHARP_SECURITY_OPTIONS)
      .resize({
        width: 2560,
        height: 2560,
        fit: "inside",
        withoutEnlargement: true,
      })
      .jpeg({
        quality: 86,
        progressive: true,
        mozjpeg: true,
        trellisQuantisation: true,
        overshootDeringing: true,
      })
      .toBuffer();

    // 3. Crisp gallery grid thumbnail: High-compression AVIF format (25-35% lighter than WebP) with WebP fallback (720px max bound for Retina sharpness)
    // Generated directly from orientedBuffer to avoid lossy intermediate WebP encoding and eliminate dead CPU waste.
    let thumbnailBuffer: Buffer;
    let thumbnailType = "image/avif";
    try {
      thumbnailBuffer = await sharp(orientedBuffer, SHARP_SECURITY_OPTIONS)
        .resize({
          width: 720,
          height: 720,
          fit: "inside",
          withoutEnlargement: true,
        })
        .avif({ quality: 80, effort: 4 })
        .toBuffer();
    } catch {
      thumbnailType = "image/webp";
      thumbnailBuffer = await sharp(orientedBuffer, SHARP_SECURITY_OPTIONS)
        .resize({
          width: 720,
          height: 720,
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality: 84, effort: 5, smartSubsample: true })
        .toBuffer();
    }

    // 5. ThumbHash placeholder generation (100x100 raw RGBA)
    const hashImage = await sharp(thumbnailBuffer, SHARP_SECURITY_OPTIONS)
      .resize(100, 100, { fit: "inside" })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const bytes = rgbaToThumbHash(
      hashImage.info.width,
      hashImage.info.height,
      hashImage.data,
    );
    const thumbHash = Array.from(bytes)
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");

    return {
      previewBuffer,
      thumbnailBuffer,
      thumbnailType,
      optimizedOriginalBuffer: optimizedOriginal.buffer,
      optimizedOriginalType: optimizedOriginal.type,
      optimizedOriginalSize: optimizedOriginal.size,
      width,
      height,
      thumbHash,
    };
  } finally {
    if (lockAcquired) {
      await cache.deleteIfValue(lockKey, lockToken).catch(() => false);
    }
    releaseSlot();
  }
}

/**
 * Normalize a rotation angle to a canonical clockwise multiple of 90 degrees (0 | 90 | 180 | 270).
 */
export function normalizeRotationAngle(angle: number): 0 | 90 | 180 | 270 {
  if (
    typeof angle !== "number" ||
    !Number.isFinite(angle) ||
    !Number.isInteger(angle)
  ) {
    throw new BizError("photo.invalidRotation");
  }
  const normalized = ((angle % 360) + 360) % 360;
  if (
    normalized !== 0 &&
    normalized !== 90 &&
    normalized !== 180 &&
    normalized !== 270
  ) {
    throw new BizError("photo.invalidRotation");
  }
  return normalized as 0 | 90 | 180 | 270;
}

/**
 * Physically rotate an image buffer by a clockwise multiple of 90 degrees and regenerate all derivatives.
 */
export async function rotatePhotoImages(
  buffer: Buffer,
  angle: number,
  mimeType?: string,
): Promise<ProcessedPhotoImages> {
  const normalizedAngle = normalizeRotationAngle(angle);
  if (normalizedAngle === 0) {
    return processPhotoImages(buffer, mimeType);
  }

  const releaseSlot = await acquireImageProcessingSlot();
  let rotatedBuffer: Buffer;
  let workingMime = mimeType || "image/jpeg";
  try {
    const meta = await sharp(buffer, SHARP_SECURITY_OPTIONS).metadata();
    if (!validateImageDimensions(meta.width ?? 0, meta.height ?? 0)) {
      throw new BizError("photo.imageDimensionsExceeded", 400);
    }
    const format = (meta.format || "").toLowerCase();
    let rotatedPipeline = sharp(buffer, SHARP_SECURITY_OPTIONS)
      .autoOrient()
      .rotate(normalizedAngle);

    if (
      format === "jpeg" ||
      format === "jpg" ||
      workingMime === "image/jpeg" ||
      workingMime === "image/jpg"
    ) {
      workingMime = "image/jpeg";
      rotatedPipeline = rotatedPipeline.jpeg({
        quality: 92,
        mozjpeg: true,
        progressive: true,
      });
    } else if (format === "png" || workingMime === "image/png") {
      workingMime = "image/png";
      rotatedPipeline = rotatedPipeline.png({
        compressionLevel: 9,
        adaptiveFiltering: true,
      });
    } else if (format === "webp" || workingMime === "image/webp") {
      workingMime = "image/webp";
      rotatedPipeline = rotatedPipeline.webp({
        quality: 92,
        smartSubsample: true,
      });
    } else if (format === "avif" || workingMime === "image/avif") {
      workingMime = "image/avif";
      rotatedPipeline = rotatedPipeline.avif({ quality: 90, effort: 4 });
    } else if (format === "gif" || workingMime === "image/gif") {
      workingMime = "image/gif";
      rotatedPipeline = sharp(buffer, {
        ...SHARP_SECURITY_OPTIONS,
        animated: true,
      })
        .autoOrient()
        .rotate(normalizedAngle)
        .gif();
    } else {
      // Convert HEIC/HEIF/TIFF/BMP consistently with optimizeOriginalBuffer
      workingMime = "image/jpeg";
      rotatedPipeline = rotatedPipeline.jpeg({
        quality: 92,
        mozjpeg: true,
        progressive: true,
      });
    }

    rotatedBuffer = await rotatedPipeline.toBuffer();
  } finally {
    releaseSlot();
  }
  return processPhotoImages(rotatedBuffer, workingMime);
}
