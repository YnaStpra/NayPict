import { Hono } from "hono";
import { contextStorage } from "hono/context-storage";
import { bodyLimit } from "hono/body-limit";
import { etag } from "hono/etag";
import result from "../model/result";
import BizError from "../error/biz-error";
import { security } from "../security/security";
import { csrfProtection } from "../security/csrf";
import { apiCors } from "../security/cors";
import { botBlocker } from "../security/bot-blocker";
import { i18nMiddleware, t } from "@/server/i18n";
import type { HonoEnv } from "./type";
import {
  createRequestCorrelationId,
  runWithRequestCorrelation,
} from "@/server/lib/request-correlation";

// This module creates Hono App and registers common middleware, compression, and error handling.

export function createHonoApp() {
  const instance = new Hono<HonoEnv>().basePath("/api");

  instance.use("*", async (c, next) => {
    const requestId = createRequestCorrelationId(c.req.header("x-request-id"));
    c.header("x-request-id", requestId);
    await runWithRequestCorrelation(requestId, next);
  });

  // Layered Request Body Limits: 250MB for binary uploads, 128KB for telemetry/CSP, and 2MB for standard JSON APIs (Anti-DoS & Memory Defense)
  instance.use("*", async (c, next) => {
    const path = c.req.path;
    const contentLength = Number(c.req.header("content-length") || "0");

    // Reject excessively large payloads early via Content-Length header check
    const isUploadPath =
      path === "/api/photo/add" ||
      path.startsWith("/api/photo/upload") ||
      path.startsWith("/api/backup/export");
    if (!isUploadPath && contentLength > 10 * 1024 * 1024) {
      return c.json(
        result.fail(
          "Payload too large (maximum 10MB allowed for non-upload requests).",
          413,
        ),
        413,
      );
    }

    // Allow up to 250MB for direct file upload and database backup endpoints
    if (isUploadPath) {
      const limiter = bodyLimit({
        maxSize: 250 * 1024 * 1024,
        onError: (ctx) =>
          ctx.json(
            result.fail(
              "Upload payload too large (maximum 250MB allowed).",
              413,
            ),
            413,
          ),
      });
      return limiter(c, next);
    }
    // Strict 128KB limit for analytics, telemetry, and CSP reports
    if (
      path.startsWith("/api/analytics") ||
      path.startsWith("/api/telemetry") ||
      path === "/api/csp-report"
    ) {
      const limiter = bodyLimit({
        maxSize: 128 * 1024,
        onError: (ctx) =>
          ctx.json(
            result.fail(
              "Telemetry payload too large (maximum 128KB allowed).",
              413,
            ),
            413,
          ),
      });
      return limiter(c, next);
    }
    // Strict 2MB ceiling for all standard JSON/API routes (login, comments, user, settings, etc.)
    const limiter = bodyLimit({
      maxSize: 2 * 1024 * 1024,
      onError: (ctx) =>
        ctx.json(
          result.fail("Request payload too large (maximum 2MB allowed).", 413),
          413,
        ),
    });
    return limiter(c, next);
  });
  instance.use("*", etag());
  instance.use("*", apiCors);
  instance.use("*", botBlocker);
  instance.use("*", contextStorage());
  instance.use("*", i18nMiddleware);
  instance.use("*", csrfProtection);
  instance.use("*", security);

  instance.onError((err, c) => {
    if (err instanceof BizError) {
      const message = t(err.message);
      if (err.code === 401 || err.code === 403) {
        return c.json(result.fail(message, err.code), err.code);
      }
      return c.json(result.fail(message, err.code));
    }

    if (err.message?.includes("readonly database")) {
      return c.json(result.fail(t("system.readonly")));
    }

    // Sanitize and redact sensitive credentials (passwords, DB URLs, secret keys) before logging
    const sanitizeErrorLog = (error: unknown) => {
      const str = String(
        error instanceof Error ? error.stack || error.message : error,
      );
      return str
        .replace(
          /postgres(ql)?:\/\/[^\s@]+@[^\s/]+/gi,
          "postgres://[REDACTED_DB_CREDENTIALS]",
        )
        .replace(
          /(password|jwt_secret|session_secret|secret_access_key|access_key_id)=["']?[^&"'\s]+/gi,
          "$1=[REDACTED]",
        );
    };

    console.error(sanitizeErrorLog(err));
    // Return generic error — never expose internal stack trace or file paths (LOW-02)
    return c.json(result.fail("An internal server error occurred."));
  });

  return instance;
}
