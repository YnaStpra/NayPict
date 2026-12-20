import crypto from "node:crypto";
import { sign, verify } from "hono/jwt";
import { type JWTPayload } from "hono/utils/jwt/types";
import { TOKEN_COOKIE_MAX_AGE } from "@/server/const/global";

// This module handles JWT generation and verification for login sessions.

interface LoginTokenPayload extends JWTPayload {
  userId: string;
  uuid: string;
  tokenVersion?: number;
}

const JWT_HKDF_SALT = Buffer.from("naypict:jwt-salt:v2", "utf8");
const JWT_HKDF_INFO = Buffer.from("naypict:jwt-session:v2", "utf8");

function deriveJwtSigningKey(rawSecret: string): string {
  return Buffer.from(
    crypto.hkdfSync(
      "sha256",
      Buffer.from(rawSecret, "utf8"),
      JWT_HKDF_SALT,
      JWT_HKDF_INFO,
      32,
    ),
  ).toString("hex");
}

// Retrieve JWT secret from environment and fail fast if missing or insufficient.
function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();
  if (!secret) {
    throw new Error(
      "FATAL: [SECURITY] JWT_SECRET environment variable is required for authentication but not set in environment.",
    );
  }
  if (process.env.NODE_ENV === "production" && secret.length < 32) {
    throw new Error(
      "FATAL: [SECURITY] JWT_SECRET must be at least 32 characters long in production (RFC 7518 HS256 requirement).",
    );
  }
  return deriveJwtSigningKey(secret);
}

// Generate and return a JWT token after successful login with RFC 7519 standard claims.
async function createLoginToken(
  userId: string,
  uuid: string,
  tokenVersion: number,
): Promise<string> {
  const secret = getJwtSecret();
  const now = Math.floor(Date.now() / 1000);
  const payload: LoginTokenPayload = {
    userId,
    uuid,
    tokenVersion,
    iss: "naypict",
    aud: "naypict-web",
    nbf: now - 5, // 5 seconds tolerance for clock drift
    iat: now,
    exp: now + TOKEN_COOKIE_MAX_AGE,
  };

  return sign(payload, secret);
}

// Verify login JWT safely without throwing uncaught exceptions.
async function verifyLoginToken(
  token: string | undefined,
): Promise<LoginTokenPayload | null> {
  if (!token) {
    return null;
  }

  const rawSecret = process.env.JWT_SECRET?.trim();
  if (!rawSecret) {
    console.error(
      "FATAL: [SECURITY] JWT_SECRET is not configured — token verification rejected.",
    );
    return null;
  }

  try {
    let payload: LoginTokenPayload | null = null;
    const derivedKey = deriveJwtSigningKey(rawSecret);
    try {
      payload = (await verify(token, derivedKey, "HS256")) as LoginTokenPayload;
    } catch {
      const previousSecret = process.env.JWT_SECRET_PREVIOUS?.trim();
      const previousExpiresAt = Date.parse(
        process.env.JWT_SECRET_PREVIOUS_EXPIRES_AT || "",
      );
      if (
        previousSecret &&
        previousSecret !== rawSecret &&
        previousSecret.length >= 32 &&
        Number.isFinite(previousExpiresAt) &&
        Date.now() < previousExpiresAt
      ) {
        const previousKey = deriveJwtSigningKey(previousSecret);
        payload = (await verify(
          token,
          previousKey,
          "HS256",
        )) as LoginTokenPayload;
      } else {
        throw new Error("invalid signature");
      }
    }

    if (
      !payload ||
      typeof payload.userId !== "string" ||
      typeof payload.uuid !== "string" ||
      typeof payload.tokenVersion !== "number" ||
      !Number.isInteger(payload.tokenVersion) ||
      payload.tokenVersion < 1 ||
      payload.iss !== "naypict" ||
      payload.aud !== "naypict-web"
    ) {
      return null;
    }

    return payload as LoginTokenPayload;
  } catch {
    return null;
  }
}

export { createLoginToken, verifyLoginToken };
export type { LoginTokenPayload };
