import { createHonoApp } from './hono';
import { registerAlbumApi } from '../api/album-api';
import { registerPhotoApi } from '../api/photo-api';
import { registerStorageApi } from '../api/storage-api';
import { registerUserApi } from '../api/user-api';
import { registerLoginApi } from '../api/login-api';
import { registerSettingApi } from '../api/setting-api';
import { registerTotpApi } from '../api/totp-api';
import { registerWebauthnApi } from '../api/webauthn-api';
import { registerCommentApi } from '../api/comment-api';
import { registerInsightsApi } from '../api/insights-api';
import { registerLocationApi } from '../api/location-api';
import { registerCspApi } from '../api/csp-api';
import { registerHealthApi } from '../api/health-api';
import { registerBackupApi } from '../api/backup-api';
import { registerSessionApi } from '../api/session-api';
import { registerReactionApi } from '../api/reaction-api';
import { registerCronApi } from '../api/cron-api';
import { registerSyncApi } from '../api/sync-api';
import { registerAnalyticsApi } from '../api/analytics-api';
import { registerStorageCleanerApi } from '../api/storage-cleaner-api';
import { registerAuditApi } from '../api/audit-api';

// This module creates a fresh Hono application instance with all API routes attached per request handler.

export function getApp() {
  const instance = createHonoApp();
  registerHealthApi(instance);
  registerSyncApi(instance);
  registerCronApi(instance);
  registerAlbumApi(instance);
  registerPhotoApi(instance);
  registerStorageApi(instance);
  registerStorageCleanerApi(instance);
  registerUserApi(instance);
  registerLoginApi(instance);
  registerSettingApi(instance);
  registerTotpApi(instance);
  registerWebauthnApi(instance);
  registerCommentApi(instance);
  registerReactionApi(instance);
  registerInsightsApi(instance);
  registerAnalyticsApi(instance);
  registerLocationApi(instance);
  registerCspApi(instance);
  registerBackupApi(instance);
  registerSessionApi(instance);
  registerAuditApi(instance);
  return instance;
}

export const app = getApp();

