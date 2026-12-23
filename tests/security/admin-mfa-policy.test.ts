import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  isAdminMfaEnrollmentPath,
  isAdminMfaEnforcementEnabled,
  mustUsePasskeyForAdminPasswordLogin,
} from "@/server/security/admin-mfa-policy";

describe("Admin MFA enforcement policy", () => {
  const originalValue = process.env.ADMIN_MFA_REQUIRED;

  afterEach(() => {
    if (originalValue === undefined) {
      delete process.env.ADMIN_MFA_REQUIRED;
    } else {
      process.env.ADMIN_MFA_REQUIRED = originalValue;
    }
  });

  it("is enabled only by an explicit true value", () => {
    process.env.ADMIN_MFA_REQUIRED = "true";
    assert.equal(isAdminMfaEnforcementEnabled(), true);
    process.env.ADMIN_MFA_REQUIRED = "false";
    assert.equal(isAdminMfaEnforcementEnabled(), false);
    delete process.env.ADMIN_MFA_REQUIRED;
    assert.equal(isAdminMfaEnforcementEnabled(), false);
  });

  it("allows enrollment routes but not general admin routes", () => {
    assert.equal(isAdminMfaEnrollmentPath("/totp/setup"), true);
    assert.equal(isAdminMfaEnrollmentPath("/webauthn/register/verify"), true);
    assert.equal(isAdminMfaEnrollmentPath("/user/list"), false);
  });

  it("requires a passkey for password login only for passkey-only admins", () => {
    process.env.ADMIN_MFA_REQUIRED = "true";
    assert.equal(mustUsePasskeyForAdminPasswordLogin(1, false, true), true);
    assert.equal(mustUsePasskeyForAdminPasswordLogin(1, true, true), false);
    assert.equal(mustUsePasskeyForAdminPasswordLogin(1, false, false), false);
    assert.equal(mustUsePasskeyForAdminPasswordLogin(2, false, true), false);
  });
});
