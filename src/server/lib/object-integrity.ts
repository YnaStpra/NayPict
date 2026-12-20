import crypto from "node:crypto";

function deriveObjectManifestKey(secret: string): Buffer {
  return Buffer.from(
    crypto.hkdfSync(
      "sha256",
      Buffer.from(secret, "utf8"),
      Buffer.from("naypict:object-manifest:v1", "utf8"),
      Buffer.from("naypict:storage-integrity", "utf8"),
      32,
    ),
  );
}

function getObjectManifestKeys(): Buffer[] {
  const active =
    process.env.OBJECT_MANIFEST_SECRET?.trim() ||
    process.env.JWT_SECRET?.trim();
  const previous = [
    process.env.OBJECT_MANIFEST_SECRET_PREVIOUS?.trim(),
    process.env.JWT_SECRET_PREVIOUS?.trim(),
  ].filter((secret): secret is string => Boolean(secret && secret !== active));
  if (!active) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        "FATAL: OBJECT_MANIFEST_SECRET or JWT_SECRET is required to create object manifests.",
      );
    }
    return [Buffer.from("naypict-manifest-test-only")];
  }
  return [active, ...previous].map(deriveObjectManifestKey);
}

export function createObjectIntegrityManifest(params: {
  key: string;
  checksum: string;
  size: number;
  type: string;
}): string {
  const payload = `${params.key}\n${params.checksum}\n${params.size}\n${params.type.trim().toLowerCase()}`;
  const signature = crypto
    .createHmac("sha256", getObjectManifestKeys()[0])
    .update(payload)
    .digest("hex");
  return `naypict-manifest-v1:${signature}:${payload.length}`;
}

export function verifyObjectIntegrityManifest(params: {
  key: string;
  checksum: string;
  size: number;
  type: string;
  manifest: string;
}): boolean {
  const payload = `${params.key}\n${params.checksum}\n${params.size}\n${params.type.trim().toLowerCase()}`;
  const actual = Buffer.from(params.manifest);
  return getObjectManifestKeys().some((key) => {
    const signature = crypto
      .createHmac("sha256", key)
      .update(payload)
      .digest("hex");
    const expected = Buffer.from(
      `naypict-manifest-v1:${signature}:${payload.length}`,
    );
    return (
      actual.length === expected.length &&
      crypto.timingSafeEqual(actual, expected)
    );
  });
}
