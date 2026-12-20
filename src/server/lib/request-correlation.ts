import crypto from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";

const requestCorrelationStorage = new AsyncLocalStorage<string>();

export function createRequestCorrelationId(_rawId?: string | null): string {
  return crypto.randomUUID();
}

export function runWithRequestCorrelation<T>(
  requestId: string,
  callback: () => T,
): T {
  return requestCorrelationStorage.run(requestId, callback);
}

export function getRequestCorrelationId(): string | undefined {
  return requestCorrelationStorage.getStore();
}
