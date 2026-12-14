const SECRET_ENV_KEYS = [
  "JWT_SECRET",
  "TOTP_ENCRYPTION_KEY",
  "STORAGE_ENCRYPTION_KEY",
  "MEDIA_GATEWAY_SECRET",
  "DOWNLOAD_SIGNING_SECRET",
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

  return { tooShort, duplicates, weak, warnings };
}
