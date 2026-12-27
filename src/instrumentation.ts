// This module registers server-side initialization tasks when the Next.js app starts.

export async function register() {
  if (process.env.NEXT_RUNTIME === "edge") {
    return;
  }

  // 1. Enforce strict JWT_SECRET validation on startup (fail fast in production)
  const jwtSecret = process.env.JWT_SECRET?.trim();
  if (
    process.env.NODE_ENV === "production" &&
    !process.env.NEXT_PHASE?.includes("build")
  ) {
    if (!jwtSecret || jwtSecret.length < 32) {
      const errorMsg =
        "FATAL: [SECURITY] JWT_SECRET environment variable is missing or too short (minimum 32 characters). Application startup aborted for security.";
      console.error(
        `\n==================================================================\n${errorMsg}\n==================================================================\n`,
      );
      throw new Error(errorMsg);
    }

    const { auditSecretHygiene } = await import("@/server/lib/secret-hygiene");
    const hygiene = auditSecretHygiene(process.env);
    for (const warning of hygiene.warnings) {
      console.warn(warning);
    }
    if (
      hygiene.tooShort.length ||
      hygiene.duplicates.length ||
      hygiene.weak.length
    ) {
      const invalidKeys = new Set([
        ...hygiene.tooShort,
        ...hygiene.weak,
        ...hygiene.duplicates.flat(),
      ]);
      throw new Error(
        `[SECURITY] Refusing startup: configure unique, non-placeholder secrets of at least 32 characters (${[...invalidKeys].join(", ")}).`,
      );
    }
    if (
      process.env.REQUIRE_SIGNED_SECURITY_AUDIT?.trim().toLowerCase() ===
        "true" &&
      !process.env.SECURITY_AUDIT_INTEGRITY_KEY?.trim()
    ) {
      throw new Error(
        "[SECURITY] REQUIRE_SIGNED_SECURITY_AUDIT requires SECURITY_AUDIT_INTEGRITY_KEY.",
      );
    }
  } else if (!jwtSecret) {
    console.warn(
      "[SECURITY WARNING] JWT_SECRET environment variable is not configured. Authentication will fail until JWT_SECRET is set in .env.",
    );
  }

  // Reject legacy or native public R2 domains so originals cannot bypass the media authorization proxy.
  if (
    process.env.NODE_ENV === "production" &&
    !process.env.NEXT_PHASE?.includes("build")
  ) {
    const legacyPublicUrl = process.env.R2_PUBLIC_URL?.trim();

    const rawMediaGatewayUrl = process.env.R2_MEDIA_GATEWAY_URL?.trim();
    const mediaGatewayUrl = rawMediaGatewayUrl
      ? rawMediaGatewayUrl.startsWith("http://") ||
        rawMediaGatewayUrl.startsWith("https://")
        ? rawMediaGatewayUrl
        : `https://${rawMediaGatewayUrl}`
      : "";
    const gatewayHost = mediaGatewayUrl
      ? new URL(mediaGatewayUrl).hostname.toLowerCase()
      : "";

    if (
      legacyPublicUrl ||
      gatewayHost === "r2.dev" ||
      gatewayHost.endsWith(".r2.dev")
    ) {
      throw new Error(
        "FATAL: [SECURITY] Disable native R2 public access, remove R2_PUBLIC_URL, and configure R2_MEDIA_GATEWAY_URL with the allowlisted Worker gateway.",
      );
    }
  }

  // 2. Run Drizzle ORM PostgreSQL migrations on startup.
  const { migrate } = await import("@/server/infra/migrate");
  await migrate();

  // 3. Initialize admin user from ADMIN + PASSWORD env vars.
  const { userService } = await import("@/server/service/user-service");
  await userService.init();

  // 4. Background cron tasks are only started on one dedicated non-serverless instance.
  if (!process.env.VERCEL && process.env.ENABLE_CRON !== "false") {
    const { startTasks } = await import("@/server/task");
    startTasks();
  }
}
