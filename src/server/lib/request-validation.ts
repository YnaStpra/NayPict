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
