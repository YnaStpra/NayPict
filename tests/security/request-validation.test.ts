import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Hono } from "hono";
import BizError from "@/server/error/biz-error";
import {
  loginRequestSchema,
  parseValidatedJson,
} from "@/server/lib/request-validation";

describe("Runtime request validation", () => {
  function createApp() {
    const app = new Hono();
    app.onError((error, context) => {
      if (error instanceof BizError) {
        return context.json(
          { message: error.message },
          error.code as 400 | 413,
        );
      }
      return context.json({ message: "unexpected" }, 500);
    });
    app.post("/login", async (context) => {
      const body = await parseValidatedJson(context, loginRequestSchema, 256);
      return context.json(body);
    });
    return app;
  }

  it("accepts a valid JSON login payload", async () => {
    const response = await createApp().request("/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "pass1234" }),
    });
    assert.equal(response.status, 200);
  });

  it("rejects malformed, wrong-content-type, and unknown-field payloads", async () => {
    const app = createApp();
    const malformed = await app.request("/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    });
    const wrongType = await app.request("/login", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ username: "admin", password: "pass1234" }),
    });
    const extraField = await app.request("/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        username: "admin",
        password: "pass1234",
        admin: true,
      }),
    });
    assert.equal(malformed.status, 400);
    assert.equal(wrongType.status, 400);
    assert.equal(extraField.status, 400);
  });

  it("rejects request bodies beyond the configured byte limit", async () => {
    const response = await createApp().request("/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "x".repeat(300) }),
    });
    assert.equal(response.status, 413);
  });
});
