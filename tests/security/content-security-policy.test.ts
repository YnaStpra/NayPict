import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { proxy } from "../../src/proxy";
import {
  createContentSecurityPolicy,
  normalizeCspOrigin,
} from "../../src/server/security/content-security-policy";

describe("Content Security Policy", () => {
  it("uses a per-request script nonce without unsafe-inline or generic HTTPS sources", () => {
    const policy = createContentSecurityPolicy({
      nonce: "random-request-nonce",
      mediaGatewayUrl: "https://media.example.test/path",
    });
    const scriptSource = policy
      .split("; ")
      .find((directive) => directive.startsWith("script-src"));

    assert.equal(
      scriptSource,
      "script-src 'self' 'nonce-random-request-nonce' https://challenges.cloudflare.com",
    );
    assert.equal(policy.includes("script-src 'self' 'unsafe-inline'"), false);
    assert.equal(policy.includes("img-src https:"), false);
    assert.equal(policy.includes("media-src https:"), false);
    assert.equal(policy.includes("https://media.example.test"), true);
  });

  it("accepts only explicit secure origins in production", () => {
    assert.equal(
      normalizeCspOrigin("https://storage.example.test:8443/path"),
      "https://storage.example.test:8443",
    );
    assert.equal(normalizeCspOrigin("http://storage.example.test"), null);
    assert.equal(normalizeCspOrigin("javascript:alert(1)"), null);
    assert.equal(
      normalizeCspOrigin("https://user:pass@storage.example.test"),
      null,
    );
  });

  it("allows localhost HTTP origins only during development", () => {
    assert.equal(
      normalizeCspOrigin("http://localhost:9000", true),
      "http://localhost:9000",
    );
    assert.equal(normalizeCspOrigin("http://localhost:9000"), null);
  });

  it("attaches the strict report-only policy and nonce to page requests", async () => {
    const response = await proxy(
      new NextRequest("https://naypict.example/photos"),
    );
    const reportPolicy = response.headers.get(
      "Content-Security-Policy-Report-Only",
    );

    assert.ok(reportPolicy);
    assert.match(reportPolicy, /script-src 'self' 'nonce-[A-Za-z0-9+/=]+'/);
    assert.equal(response.headers.get("x-middleware-next"), "1");
  });
});
