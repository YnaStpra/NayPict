import { albumTab } from '@/server/entity/album';
import { albumPhotoTab } from '@/server/entity/album-photo';
import { cacheTab } from '@/server/entity/cache';
import { commentTab } from '@/server/entity/comment';
import { exifTab } from '@/server/entity/exif';
import { fileTab } from '@/server/entity/file';
import { photoTab } from '@/server/entity/photo';
import { photoReactionTab } from '@/server/entity/reaction';
import { photoViewTab } from '@/server/entity/insights';
import { securityAuditTab } from '@/server/entity/security-audit';
import { visitorSessionTab, visitorActivityTab } from '@/server/entity/analytics';
import { settingTab } from '@/server/entity/setting';
import { storageTab } from '@/server/entity/storage';
import { userTab } from '@/server/entity/user';
import { webauthnCredentialTab } from '@/server/entity/webauthn';

// This module exports uniformly Drizzle Database table structure.

const schema = {
  albumPhotoTab,
  albumTab,
  cacheTab,
  commentTab,
  exifTab,
  fileTab,
  photoTab,
  photoReactionTab,
  photoViewTab,
  securityAuditTab,
  settingTab,
  storageTab,
  userTab,
  visitorSessionTab,
  visitorActivityTab,
  webauthnCredentialTab,
};

export { schema };

