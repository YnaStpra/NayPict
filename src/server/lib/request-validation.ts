import type { Context } from "hono";
import { z } from "zod";
import BizError from "@/server/error/biz-error";

export const loginRequestSchema = z
  .object({
    username: z.string().trim().min(1).max(64),
    password: z.string().min(1).max(128),
    code: z.string().max(128).optional(),
    tempToken: z.string().max(256).optional(),
    turnstileToken: z.string().max(4096).optional(),
  })
  .strict();

const userIdSchema = z.string().trim().min(1).max(128);
const userTypeSchema = z.union([z.literal(1), z.literal(2)]);
const passwordSchema = z.string().min(8).max(128);

export const userAddRequestSchema = z
  .object({
    username: z.string().trim().min(1).max(64),
    password: passwordSchema,
    type: userTypeSchema,
  })
  .strict();

export const userSetRequestSchema = z
  .object({
    userId: userIdSchema,
    username: z.string().trim().min(1).max(64),
    password: z
      .string()
      .max(128)
      .refine((value) => !value.trim() || value.trim().length >= 8)
      .optional(),
    type: userTypeSchema,
  })
  .strict();

export const userPasswordRequestSchema = z
  .object({
    oldPassword: z.string().max(128).optional(),
    password: passwordSchema,
  })
  .strict();

export const userToggleStatusRequestSchema = z
  .object({ userId: userIdSchema })
  .strict();

export const userDeleteRequestSchema = z
  .object({ userId: userIdSchema })
  .strict();

export const userAvatarRequestSchema = z
  .object({
    avatar: z
      .string()
      .max(2_800_000)
      .regex(/^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/),
  })
  .strict();

export const sudoRequestSchema = z
  .object({
    password: z.string().min(1).max(128),
    code: z.string().max(128).optional(),
  })
  .strict();

const storageText = z.string().max(2048).nullable().optional();

export const storageAddRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(128),
    type: z.number().int().min(1).max(10),
    domain: storageText,
    bucket: storageText,
    region: storageText,
    endpoint: storageText,
    accessKey: z.string().max(512).nullable().optional(),
    secretKey: z.string().max(4096).nullable().optional(),
    userId: z.string().max(128).nullable().optional(),
    sort: z.number().int().optional(),
    status: z.number().int().nullable().optional(),
  })
  .strict();

export const storageSetRequestSchema = z
  .object({
    storageId: userIdSchema,
    name: z.string().trim().min(1).max(128),
    type: z.number().int().min(1).max(10),
    domain: storageText,
    bucket: storageText,
    region: storageText,
    endpoint: storageText,
    accessKey: z.string().max(512).nullable().optional(),
    secretKey: z.string().max(4096).nullable().optional(),
    userId: z.string().max(128).nullable().optional(),
    sort: z.number().int().optional(),
    status: z.number().int().nullable().optional(),
  })
  .strict();

export const storageIdRequestSchema = z
  .object({ storageId: userIdSchema })
  .strict();

const nonEmptyIdSchema = z.string().trim().min(1).max(128);
const optionalIdSchema = z.string().trim().max(128).nullable().optional();

export const commentListRequestSchema = z
  .object({ photoId: z.string().max(128).optional() })
  .strict();

export const commentAddRequestSchema = z
  .object({
    photoId: z.string().max(128).optional(),
    name: z.string().max(200),
    content: z.string().max(2000),
    visitorId: z.string().max(128).optional(),
    sessionId: z.string().max(128).optional(),
    turnstileToken: z.string().max(4096).optional(),
    website: z.string().max(512).optional(),
    timestamp: z.number().finite().positive(),
  })
  .strict();

export const commentAdminListRequestSchema = z
  .object({
    page: z.number().int().min(1).max(100_000).optional(),
    size: z.number().int().min(1).max(100).optional(),
    photoId: z.string().max(128).optional(),
    keyword: z.string().max(200).optional(),
    status: z.enum(["all", "replied", "unreplied"]).optional(),
  })
  .strict();

export const commentReplyRequestSchema = z
  .object({
    commentId: nonEmptyIdSchema,
    replyContent: z.string().max(2000),
  })
  .strict();

export const commentIdRequestSchema = z
  .object({ commentId: nonEmptyIdSchema })
  .strict();

export const settingSetRequestSchema = z
  .object({
    syncDelete: z.number().int().min(0).max(10),
    clearLast: z.number().int().min(0).max(10),
    photoDedup: z.number().int().min(0).max(10),
    onThisDay: z.number().int().min(0).max(10).optional(),
    watermarkEnabled: z.number().int().min(0).max(10).optional(),
    watermarkText: z.string().max(200).optional(),
    rightClickGuard: z.number().int().min(0).max(10).optional(),
    hidePublicGps: z.number().int().min(0).max(10).optional(),
  })
  .strict();

export const landingPrioritySetRequestSchema = z
  .object({
    photoIds: z.array(nonEmptyIdSchema).max(50),
  })
  .strict();

export const albumAddRequestSchema = z
  .object({ name: z.string().trim().min(1).max(200) })
  .strict();

export const albumIdRequestSchema = z
  .object({ albumId: nonEmptyIdSchema })
  .strict();

export const albumSetNameRequestSchema = z
  .object({
    albumId: nonEmptyIdSchema,
    name: z.string().trim().min(1).max(200),
  })
  .strict();

export const albumSetCoverRequestSchema = z
  .object({
    albumId: nonEmptyIdSchema,
    photoId: optionalIdSchema,
    autoSelect: z.boolean().optional(),
  })
  .strict();

export const albumAddPhotoRequestSchema = z
  .object({
    albumIds: z.array(nonEmptyIdSchema).min(1).max(500),
    photoIds: z.array(nonEmptyIdSchema).min(1).max(500),
  })
  .strict();

export const albumRemovePhotoRequestSchema = z
  .object({
    albumId: nonEmptyIdSchema,
    photoIds: z.array(nonEmptyIdSchema).min(1).max(500),
  })
  .strict();

export const albumTogglePinPhotoRequestSchema = z
  .object({
    albumId: nonEmptyIdSchema,
    photoId: nonEmptyIdSchema,
  })
  .strict();

export const albumReorderRequestSchema = z
  .object({
    albumIds: z.array(nonEmptyIdSchema).min(1).max(500),
  })
  .strict();

export const photoPresignedUploadUrlRequestSchema = z
  .object({
    filename: z.string().trim().min(1).max(512),
    fileType: z.string().trim().min(1).max(128),
    storageId: optionalIdSchema.transform((v) => v ?? undefined),
    size: z.number().finite().positive().max(2 * 1024 * 1024 * 1024).optional(),
  })
  .strict();

export const photoBatchEditRequestSchema = z
  .object({
    photoIds: z.array(nonEmptyIdSchema).min(1).max(500),
    visibility: z.number().int().min(0).max(10).nullable().optional(),
    allowDownload: z.boolean().nullable().optional(),
    takenTime: z.string().max(128).nullable().optional(),
    latitude: z.number().finite().min(-90).max(90).nullable().optional(),
    longitude: z.number().finite().min(-180).max(180).nullable().optional(),
    altitude: z.number().finite().min(-1000).max(100_000).nullable().optional(),
    name: z.string().max(512).nullable().optional(),
    nameMode: z.enum(["set", "prefix", "suffix", "replace"]).nullable().optional(),
    findText: z.string().max(512).nullable().optional(),
    replaceText: z.string().max(512).nullable().optional(),
  })
  .strict();

export const photoSetVisibilityRequestSchema = z
  .object({
    photoIds: z.array(nonEmptyIdSchema).min(1).max(500),
    visibility: z.number().int().min(0).max(10),
  })
  .strict();

export const photoSetAllowDownloadRequestSchema = z
  .object({
    photoIds: z.array(nonEmptyIdSchema).min(1).max(500),
    allowDownload: z.boolean(),
  })
  .strict();

export const photoRotateRequestSchema = z
  .object({
    photoId: nonEmptyIdSchema,
    angle: z.number().finite().min(-360).max(360),
    mode: z.enum(["delta", "absolute"]).optional(),
  })
  .strict();

export const photoAddDirectRequestSchema = z
  .object({
    photoId: nonEmptyIdSchema,
    key: z.string().trim().min(1).max(1024),
    previewKey: z.string().trim().min(1).max(1024),
    thumbnailKey: z.string().trim().min(1).max(1024),
    previewSize: z.number().finite().positive().max(50 * 1024 * 1024).optional(),
    thumbnailSize: z.number().finite().positive().max(20 * 1024 * 1024).optional(),
    storageId: nonEmptyIdSchema,
    name: z.string().trim().min(1).max(512),
    size: z.number().finite().positive().max(500 * 1024 * 1024),
    type: z.string().trim().min(1).max(128),
    width: z.number().int().min(1).max(100_000),
    height: z.number().int().min(1).max(100_000),
    checksum: z.string().trim().min(32).max(128),
    thumbHash: z.string().max(512).optional(),
    albumId: z.string().max(128).optional(),
    lastModified: z.number().finite().min(0).optional(),
    allowDownload: z.boolean().optional(),
    latitude: z.number().finite().min(-90).max(90).optional(),
    longitude: z.number().finite().min(-180).max(180).optional(),
    altitude: z.number().finite().min(-1000).max(100_000).optional(),
    takenTime: z.string().max(128).optional(),
    exifJson: z.string().max(512 * 1024).optional(),
    thumbnailType: z.string().max(64).optional(),
  })
  .strict();

export const photoAddVideoRequestSchema = z
  .object({
    key: z.string().trim().min(1).max(1024),
    storageId: nonEmptyIdSchema,
    name: z.string().trim().min(1).max(512),
    size: z.number().finite().positive().max(2 * 1024 * 1024 * 1024),
    type: z.string().trim().min(1).max(128),
    width: z.number().int().min(0).max(100_000),
    height: z.number().int().min(0).max(100_000),
    duration: z.number().finite().min(0).max(86_400).optional(),
    checksum: z.string().trim().min(32).max(128),
    thumbHash: z.string().max(512).optional(),
    albumId: z.string().max(128).optional(),
    lastModified: z.number().finite().min(0).optional(),
    allowDownload: z.boolean().optional(),
    latitude: z.number().finite().min(-90).max(90).optional(),
    longitude: z.number().finite().min(-180).max(180).optional(),
    altitude: z.number().finite().min(-1000).max(100_000).optional(),
    takenTime: z.string().max(128).optional(),
    exifJson: z.string().max(512 * 1024).optional(),
    posterBase64: z.string().max(1_800_000).optional(),
    videoThumbnailKey: z.string().max(1024).optional(),
    videoThumbnailSize: z.number().finite().positive().max(20 * 1024 * 1024).optional(),
  })
  .strict();

export async function parseValidatedJson<T extends z.ZodType>(
  context: Context,
  schema: T,
  maxBytes = 64 * 1024,
): Promise<z.infer<T>> {
  const contentType = context.req
    .header("content-type")
    ?.split(";", 1)[0]
    .trim()
    .toLowerCase();
  if (contentType !== "application/json") {
    throw new BizError("request.invalid", 400);
  }

  const declaredLength = Number(context.req.header("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new BizError("request.tooLarge", 413);
  }

  const stream = context.req.raw.body;
  if (!stream) {
    throw new BizError("request.invalid", 400);
  }

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new BizError("request.tooLarge", 413);
      }
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof BizError) {
      throw error;
    }
    throw new BizError("request.invalid", 400);
  }

  const rawBody = Buffer.concat(chunks).toString("utf8");

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    throw new BizError("request.invalid", 400);
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new BizError("request.invalid", 400);
  }
  return parsed.data;
}
