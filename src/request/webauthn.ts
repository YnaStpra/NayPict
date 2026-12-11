import { http } from "@/request/request";
import { type UserInfoVo } from "@/server/entity/vo/user";

export interface WebauthnCredentialVo {
  id: string;
  name: string;
  deviceType: string;
  backedUp: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

// List current user's registered WebAuthn passkeys
export function listPasskeys() {
  return http.get<WebauthnCredentialVo[]>('/webauthn/credentials');
}

// Generate WebAuthn registration options (requires Sudo mode)
export function getPasskeyRegisterOptions() {
  return http.post<Record<string, unknown>>('/webauthn/register/options', {});
}

// Verify WebAuthn attestation response and save passkey (requires Sudo mode)
export function verifyPasskeyRegistration(params: {
  response: unknown;
  name?: string;
}) {
  return http.post<WebauthnCredentialVo>('/webauthn/register/verify', params);
}

// Delete a registered passkey by record ID (requires Sudo mode)
export function deletePasskey(id: string) {
  return http.post<void>('/webauthn/credential/delete', { id });
}

// Generate public WebAuthn authentication options for Passkey sign-in
export function getPasskeyLoginOptions(username?: string) {
  return http.post<{
    challengeToken: string;
    options: Record<string, unknown>;
  }>('/webauthn/login/options', { username: username?.trim() || undefined });
}

// Verify WebAuthn assertion response and establish authenticated session
export function verifyPasskeyLogin(params: {
  challengeToken: string;
  response: unknown;
  turnstileToken?: string;
}) {
  return http.post<{
    user: UserInfoVo;
    isNewDevice?: boolean;
  }>('/webauthn/login/verify', params);
}
