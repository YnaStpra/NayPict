const SECRET_ENV_KEYS = [
  "JWT_SECRET",
  "TOTP_ENCRYPTION_KEY",
  "TOTP_ENCRYPTION_KEY_PREVIOUS",
  "STORAGE_ENCRYPTION_KEY",
  "STORAGE_ENCRYPTION_KEY_PREVIOUS",
  "MEDIA_GATEWAY_SECRET",
  "DOWNLOAD_SIGNING_SECRET",
  "BACKUP_ENCRYPTION_KEY",
  "BACKUP_ENCRYPTION_KEY_PREVIOUS",
  "OBJECT_MANIFEST_SECRET",
  "OBJECT_MANIFEST_SECRET_PREVIOUS",
  "SECURITY_AUDIT_INTEGRITY_KEY",
  "CRON_SECRET",
  "SECURITY_ALERT_WEBHOOK_URL",
  "TURNSTILE_SECRET_KEY",
  "JWT_SECRET_PREVIOUS",
] as const;

export interface SecretHygieneReport {
  tooShort: string[];
  duplicates: Array<[string, string]>;
  weak: string[];
  warnings: string[];
}

// Audit configured server secrets for insufficient length (< 32 chars) or cross-domain key reuse.
export function auditSecretHygiene(
  env: Record<string, string | undefined> = process.env,
  minLength = 32,
): SecretHygieneReport {
  const tooShort: string[] = [];
  const duplicates: Array<[string, string]> = [];
  const weak: string[] = [];
  const warnings: string[] = [];
  const seen = new Map<string, string>();

  for (const key of SECRET_ENV_KEYS) {
    const val = env[key]?.trim();
    if (!val) continue;

    if (val.length < minLength) {
      tooShort.push(key);
      warnings.push(
        `[SECURITY WARNING] ${key} is shorter than ${minLength} characters.`,
      );
    }

    if (
      /^(?:change[-_ ]?me|replace[-_ ]?me|your[-_ ].*|example(?:[-_ ].*)?|default(?:[-_ ].*)?|password(?:[-_ ].*)?|secret(?:[-_ ].*)?|test(?:[-_ ].*)?|development(?:[-_ ].*)?)$/i.test(
        val,
      )
    ) {
      weak.push(key);
      warnings.push(
        `[SECURITY WARNING] ${key} appears to contain a placeholder or default secret.`,
      );
    }

    const existingKey = seen.get(val);
    if (existingKey) {
      duplicates.push([existingKey, key]);
      warnings.push(
        `[SECURITY WARNING] ${key} reuses the same secret value as ${existingKey}; configure distinct secrets per domain.`,
      );
    } else {
      seen.set(val, key);
    }
  }

  if (env.JWT_SECRET_PREVIOUS?.trim()) {
    const expiresAt = Date.parse(env.JWT_SECRET_PREVIOUS_EXPIRES_AT || "");
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      warnings.push(
        "[SECURITY WARNING] JWT_SECRET_PREVIOUS is configured without a future JWT_SECRET_PREVIOUS_EXPIRES_AT; the previous key will not be accepted.",
      );
    }
  }

  if (
    env.REQUIRE_SIGNED_SECURITY_AUDIT?.trim().toLowerCase() === "true" &&
    !env.SECURITY_AUDIT_INTEGRITY_KEY?.trim()
  ) {
    warnings.push(
      "[SECURITY WARNING] REQUIRE_SIGNED_SECURITY_AUDIT is enabled but SECURITY_AUDIT_INTEGRITY_KEY is missing.",
    );
  }

  return { tooShort, duplicates, weak, warnings };
}
