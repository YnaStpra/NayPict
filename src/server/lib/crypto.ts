import { argon2id, argon2Verify } from "hash-wasm";

const encoder = new TextEncoder();

export interface HashResult {
  salt: string;
  hash: string;
}

export interface PasswordVerificationResult {
  valid: boolean;
  needsRehash: boolean;
}

// Random salt used to generate password hashes.
export function generateSalt(length: number = 16): string {
  const array = new Uint8Array(length);
  crypto.getRandomValues(array);
  return btoa(String.fromCharCode(...array));
}

// Detect if a stored hash is using the modern Argon2id format.
export function isArgon2Hash(hash: string | null | undefined): boolean {
  return Boolean(
    hash && (hash.startsWith("$argon2id$") || hash.startsWith("$argon2")),
  );
}

// Generate salted Argon2id password hash using recommended memory and iteration parameters.
export async function hashPassword(password: string): Promise<HashResult> {
  const saltBytes = new Uint8Array(16);
  crypto.getRandomValues(saltBytes);
  const salt = btoa(String.fromCharCode(...saltBytes));

  const hash = await argon2id({
    password,
    salt: saltBytes,
    parallelism: 1,
    iterations: 3,
    memorySize: 65536, // 64 MB
    hashLength: 32,
    outputType: "encoded",
  });

  return { salt, hash };
}

// Legacy SHA-256 hash generator for backward compatibility during gradual migration.
export async function genLegacySha256(
  password: string,
  salt: string,
): Promise<string> {
  const data = encoder.encode(salt + password);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return btoa(String.fromCharCode(...hashArray));
}

// Alias for legacy calls
export const genHashPassword = genLegacySha256;

// Convert hash binary to hex string.
function hashToHex(buffer: ArrayBuffer) {
  return Array.from(new Uint8Array(buffer))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

// Calculate file SHA-1 checksum.
export async function fileChecksum(file: Blob) {
  const hashBuffer = await crypto.subtle.digest(
    "SHA-1",
    await file.arrayBuffer(),
  );
  return hashToHex(hashBuffer);
}

// Constant-time string equality comparison to prevent timing attacks.
export function timingSafeEqual(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string") {
    return false;
  }

  const bufA = encoder.encode(a);
  const bufB = encoder.encode(b);

  if (bufA.length !== bufB.length) {
    return false;
  }

  let result = 0;
  for (let i = 0; i < bufA.length; i++) {
    result |= bufA[i] ^ bufB[i];
  }

  return result === 0;
}

// Verify entered password with support for both Argon2id and legacy SHA-256.
export async function verifyPasswordDetailed(
  inputPassword: string,
  salt: string,
  storedHash: string,
): Promise<PasswordVerificationResult> {
  if (!inputPassword || !storedHash) {
    return { valid: false, needsRehash: false };
  }

  // 1. If stored hash is Argon2id
  if (isArgon2Hash(storedHash)) {
    try {
      const valid = await argon2Verify({
        password: inputPassword,
        hash: storedHash,
      });
      return { valid, needsRehash: false };
    } catch {
      return { valid: false, needsRehash: false };
    }
  }

  // 2. Otherwise, check legacy SHA-256
  if (
    process.env.ALLOW_LEGACY_PASSWORD_HASHES?.trim().toLowerCase() === "false"
  ) {
    return { valid: false, needsRehash: false };
  }
  const legacyHash = await genLegacySha256(inputPassword, salt);
  const valid = timingSafeEqual(legacyHash, storedHash);

  // If valid with legacy hash, signal that this user needs automatic rehash to Argon2id
  return { valid, needsRehash: valid };
}

// Simple boolean verification function using constant-time comparison.
export async function verifyPassword(
  inputPassword: string,
  salt: string,
  storedHash: string,
): Promise<boolean> {
  const result = await verifyPasswordDetailed(inputPassword, salt, storedHash);
  return result.valid;
}

// Derive domain-separated 256-bit AES-GCM key using HKDF-SHA256 (for enc:v2 payloads).
async function deriveScopedAesKey(
  secretKey: string,
  scope: string,
  usage: "encrypt" | "decrypt",
): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(secretKey),
    "HKDF",
    false,
    ["deriveKey"],
  );

  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: enc.encode("naypict:hkdf:salt:v2"),
      info: enc.encode(`naypict:domain:${scope}`),
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    [usage],
  );
}

// Encrypt plain text using AES-256-GCM (uses HKDF domain-separated enc:v2 when scope is provided).
export async function encryptData(
  plainText: string,
  secretKey: string,
  options?: { scope?: string },
): Promise<string> {
  const enc = new TextEncoder();
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);

  let cryptoKey: CryptoKey;
  let versionPrefix = "enc:v1";

  if (options?.scope) {
    cryptoKey = await deriveScopedAesKey(secretKey, options.scope, "encrypt");
    versionPrefix = "enc:v2";
  } else {
    const keyDigest = await crypto.subtle.digest(
      "SHA-256",
      enc.encode(secretKey),
    );
    cryptoKey = await crypto.subtle.importKey(
      "raw",
      keyDigest,
      { name: "AES-GCM" },
      false,
      ["encrypt"],
    );
  }

  const cipherBuffer = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    cryptoKey,
    enc.encode(plainText),
  );

  const ivHex = hashToHex(iv.buffer);
  const cipherHex = hashToHex(cipherBuffer);

  return `${versionPrefix}:${ivHex}:${cipherHex}`;
}

// Decrypt AES-256-GCM encrypted payload (supports enc:v2 scoped HKDF and legacy enc:v1), or return unencrypted legacy text.
// Supports fail-closed mode via options.failClosed (throws if an encrypted payload is corrupted, tampered with, or uses an invalid key).
export async function decryptData(
  cipherText: string,
  secretKey: string,
  options?: {
    failClosed?: boolean;
    scope?: string;
    fallbackSecretKeys?: string[];
    onFallbackKeyUsed?: () => void;
  },
): Promise<string> {
  if (
    !cipherText ||
    (!cipherText.startsWith("enc:v1:") && !cipherText.startsWith("enc:v2:"))
  ) {
    return cipherText;
  }

  const isV2 = cipherText.startsWith("enc:v2:");
  const parts = cipherText.split(":");
  if (parts.length !== 4) {
    if (options?.failClosed) {
      throw new Error("Corrupted encrypted payload: invalid format");
    }
    return cipherText;
  }

  const ivHex = parts[2];
  const cipherHex = parts[3];

  const iv = new Uint8Array(
    ivHex.match(/.{1,2}/g)?.map((byte) => parseInt(byte, 16)) || [],
  );
  const cipherBytes = new Uint8Array(
    cipherHex.match(/.{1,2}/g)?.map((byte) => parseInt(byte, 16)) || [],
  );

  const candidateKeys = Array.from(
    new Set(
      [secretKey, ...(options?.fallbackSecretKeys || [])].filter(
        (key) => typeof key === "string" && key.length > 0,
      ),
    ),
  );
  for (let keyIndex = 0; keyIndex < candidateKeys.length; keyIndex++) {
    const candidateKey = candidateKeys[keyIndex];
    try {
      const enc = new TextEncoder();
      let cryptoKey: CryptoKey;

      if (isV2) {
        if (!options?.scope) {
          throw new Error("Domain scope required to decrypt enc:v2 payload");
        }
        cryptoKey = await deriveScopedAesKey(
          candidateKey,
          options.scope,
          "decrypt",
        );
      } else {
        const keyDigest = await crypto.subtle.digest(
          "SHA-256",
          enc.encode(candidateKey),
        );
        cryptoKey = await crypto.subtle.importKey(
          "raw",
          keyDigest,
          { name: "AES-GCM" },
          false,
          ["decrypt"],
        );
      }

      const decryptedBuffer = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv },
        cryptoKey,
        cipherBytes,
      );

      const plaintext = new TextDecoder().decode(decryptedBuffer);
      if (keyIndex > 0) options?.onFallbackKeyUsed?.();
      return plaintext;
    } catch {
      // Try the explicitly configured previous key before failing closed.
    }
  }

  if (options?.failClosed) {
    throw new Error(
      "AES-256-GCM payload decryption failed: invalid key or tampered ciphertext",
    );
  }
  return cipherText;
}
