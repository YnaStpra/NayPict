import { getContext } from 'hono/context-storage';
import type { HonoEnv } from '@/server/hono/type';

// This module reads and writes the currently requested logged-in user id.

// Put the current request to log in the user id write Hono request context.
function setUserId(userId: string) {
  getContext<HonoEnv>().set('userId', userId);
}

// Store the current authenticated session UUID in Hono request context.
function setSessionUuid(uuid: string) {
  try {
    getContext<HonoEnv>().set('sessionUuid', uuid);
  } catch {}
}

// from Hono The request context reads the currently requested logged-in user id.
function getUserId(): string {
  return getContext<HonoEnv>().get('userId') ?? '';
}

// Read the current authenticated session UUID when executing inside a Hono request context.
function getSessionUuid(): string | undefined {
  try {
    return getContext<HonoEnv>().get('sessionUuid');
  } catch {
    return undefined;
  }
}

export { getUserId, setUserId, getSessionUuid, setSessionUuid };
