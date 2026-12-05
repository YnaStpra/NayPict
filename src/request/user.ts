import { http } from "@/request/request";
import { type UserSetAvatarBo, type UserPasswordBo } from "@/server/entity/bo/user";
import { type UserInfoVo } from "@/server/entity/vo/user";

// This module encapsulates user-related interface requests.

// Query the currently logged in user information.
export function userInfo(silent = true) {
  return http.post<UserInfoVo | null>('/user/info', null, { silent });
}

// Modify the current login user password.
export function userSetUserPassword(params: UserPasswordBo) {
  return http.post<void>('/user/setUserPassword', params);
}

// Set current user avatar.
export function userSetAvatar(params: UserSetAvatarBo) {
  return http.post<string>('/user/setAvatar', params);
}

// Revoke current Sudo Mode elevation early upon user request.
export function userSudoDrop() {
  return http.post<{ active: boolean; remainingSeconds: number }>('/user/sudo/drop');
}

// Generate Passkey challenge options for elevating current Admin session to Sudo Mode.
export function userSudoPasskeyOptions() {
  return http.post<Record<string, unknown>>('/user/sudo/passkey/options', {});
}

// Verify Passkey assertion to elevate current Admin session to Sudo Mode.
export function userSudoPasskeyVerify(response: unknown) {
  return http.post<{ active: boolean; remainingSeconds: number }>('/user/sudo/passkey/verify', { response });
}

