import { UserTypeEnum } from "@/server/enums/user-enum";

const ADMIN_MFA_ENROLLMENT_PATHS = new Set([
  "/totp/status",
  "/totp/setup",
  "/totp/enable",
  "/webauthn/credentials",
  "/webauthn/register/options",
  "/webauthn/register/verify",
  "/webauthn/credential/delete",
  "/user/sudo",
  "/user/sudo/passkey/options",
  "/user/sudo/passkey/verify",
  "/user/sudo/drop",
]);

export function isAdminMfaEnforcementEnabled(): boolean {
  return process.env.ADMIN_MFA_REQUIRED?.trim().toLowerCase() === "true";
}

export function isAdminMfaEnrollmentPath(path: string): boolean {
  return ADMIN_MFA_ENROLLMENT_PATHS.has(path);
}

export function mustUsePasskeyForAdminPasswordLogin(
  userType: number,
  totpEnabled: boolean,
  hasPasskey: boolean,
): boolean {
  return (
    isAdminMfaEnforcementEnabled() &&
    userType === UserTypeEnum.ADMIN &&
    !totpEnabled &&
    hasPasskey
  );
}
