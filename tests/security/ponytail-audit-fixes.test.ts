/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { settingService } from '@/server/service/setting-service';
import { SettingHideGpsEnum, SettingOnThisDayEnum, SettingPhotoDedupEnum, SettingRightClickGuardEnum, SettingSyncDeleteEnum, SettingWatermarkEnum } from '@/server/enums/setting-enum';
import { sessionService } from '@/server/service/session-service';
import { cache } from '@/server/infra/cache';
import { AUTH_CACHE_KEY } from '@/server/const/cache';
import { S3StorageStrategy, clearS3ClientCache } from '@/server/storage/s3-storage';
import { StorageTypeEnum } from '@/server/enums/storage-enum';
import { storageService } from '@/server/service/storage-service';
import { exifService } from '@/server/service/exif-service';
import { fileService } from '@/server/service/file-service';
import { albumService } from '@/server/service/album-service';
import { userService } from '@/server/service/user-service';
import { findDuplicatePhotoGroups, invalidateDuplicateGroupsCache } from '@/server/service/photo-dedup';
import { readOrm } from '@/server/infra/db';
import BizError from '@/server/error/biz-error';

const ROOT = process.cwd();

describe('Ponytail Audit Remediation Suite', () => {
  describe('1. Cold-Start Async GPS Privacy Resolution', () => {
    it('awaits settingService.get() in resolveIsPublicGpsHidden instead of relying solely on warm memory cache', async () => {
      const origGet = settingService.get;
      const origEnv = process.env.HIDE_PUBLIC_GPS;
      delete process.env.HIDE_PUBLIC_GPS;

      let getCalls = 0;
      settingService.get = (async () => {
        getCalls++;
        return {
          syncDelete: SettingSyncDeleteEnum.ENABLE,
          clearLast: 7,
          photoDedup: SettingPhotoDedupEnum.ENABLE,
          onThisDay: SettingOnThisDayEnum.ENABLE,
          watermarkEnabled: SettingWatermarkEnum.DISABLE,
          rightClickGuard: SettingRightClickGuardEnum.DISABLE,
          hidePublicGps: SettingHideGpsEnum.ENABLE,
        };
      }) as typeof settingService.get;

      try {
        const hidden = await settingService.resolveIsPublicGpsHidden();
        assert.equal(hidden, true);
        assert.equal(getCalls, 1);
      } finally {
        settingService.get = origGet;
        if (origEnv !== undefined) process.env.HIDE_PUBLIC_GPS = origEnv;
      }
    });
  });

  describe('2. Multi-Device Session Preservation on Cold-Cache Recovery', () => {
    it('merges a second active device UUID on rehydrated cache while still rejecting revoked UUIDs', async () => {
      const userId = 'multi-device-user';
      const uuid1 = 'device-laptop-uuid';
      const uuid2 = 'device-phone-uuid';
      const revokedUuid = 'device-revoked-uuid';

      const store = new Map<string, any>();
      const origGet = cache.get;
      const origSet = cache.set;
      const origGetById = userService.getById;
      const origGetRevoked = sessionService.getRevokedUuids;

      cache.get = (async (k: string) => store.get(k) ?? null) as typeof cache.get;
      cache.set = (async (k: string, v: any) => {
        store.set(k, v);
      }) as typeof cache.set;
      sessionService.getRevokedUuids = (async () => [revokedUuid]) as typeof sessionService.getRevokedUuids;
      userService.getById = (async () => ({
        userId,
        username: 'tester',
        avatar: '',
        type: 1,
        status: 1,
        tokenVersion: 1,
      })) as typeof userService.getById;

      try {
        // Cold cache hit from Device 1
        const r1 = await sessionService.resolveValidatedSession(userId, uuid1, 1);
        assert.ok(r1.authInfo);
        assert.deepEqual(r1.authInfo.uuidList, [uuid1]);
        assert.equal(r1.authInfo.rehydrated, true);

        // Cold-rehydrated cache hit from Device 2 must merge uuid2 instead of logging Device 2 out
        const r2 = await sessionService.resolveValidatedSession(userId, uuid2, 1);
        assert.ok(r2.authInfo);
        assert.ok(r2.authInfo.uuidList.includes(uuid1));
        assert.ok(r2.authInfo.uuidList.includes(uuid2));

        // Explicitly revoked device UUID must still be rejected
        const rRevoked = await sessionService.resolveValidatedSession(userId, revokedUuid, 1);
        assert.equal(rRevoked.authInfo, null);
        assert.equal(store.get(AUTH_CACHE_KEY + userId).uuidList.includes(revokedUuid), false);
      } finally {
        cache.get = origGet;
        cache.set = origSet;
        userService.getById = origGetById;
        sessionService.getRevokedUuids = origGetRevoked;
      }
    });
  });

  describe('3. Avatar Storage Without Legacy "local" Storage ID', () => {
    it('fails with storage.configRequired when no storage exists and never queries non-existent "local"', async () => {
      const origGetStorageList = storageService.getStorageList;
      storageService.getStorageList = (async () => []) as typeof storageService.getStorageList;

      const fakeWebP = 'data:image/webp;base64,' + Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 ').toString('base64');
      try {
        await assert.rejects(
          () => userService.setAvatar({ avatar: fakeWebP }, 'user-1'),
          (err: unknown) => err instanceof BizError && err.message === 'storage.configRequired'
        );
      } finally {
        storageService.getStorageList = origGetStorageList;
      }

      const userServiceSrc = fs.readFileSync(path.join(ROOT, 'src/server/service/user-service.ts'), 'utf8');
      assert.equal(userServiceSrc.includes("'local'"), false);
    });
  });

  describe('4. S3 Client Cache Secret/Region Keying', () => {
    it('creates a new S3Client instance when secretKey or region rotates on the same storageId', () => {
      clearS3ClientCache();
      const strategy = new S3StorageStrategy() as any;
      const baseStorage = {
        storageId: 'st-1',
        name: 'R2',
        type: StorageTypeEnum.S3,
        endpoint: 'https://account.r2.cloudflarestorage.com',
        bucket: 'bucket-1',
        region: 'auto',
        accessKey: 'ak_same',
        secretKey: 'sk_one',
        domain: null,
        userId: null,
        sort: 0,
        status: 1,
      };

      const client1 = strategy.createClient(baseStorage);
      const clientSame = strategy.createClient({ ...baseStorage });
      const clientRotatedSecret = strategy.createClient({ ...baseStorage, secretKey: 'sk_two' });
      const clientRotatedRegion = strategy.createClient({ ...baseStorage, region: 'wnam' });

      assert.equal(client1, clientSame);
      assert.notEqual(client1, clientRotatedSecret);
      assert.notEqual(client1, clientRotatedRegion);

      clearS3ClientCache();
      const clientAfterClear = strategy.createClient(baseStorage);
      assert.notEqual(client1, clientAfterClear);
    });
  });

  describe('5. Architecture, Self-Hosting Isolation & Dead Code Cleanup', () => {
    it('uses singleton Hono app in Next API route adapter and avoids hardcoded author domains in security config', () => {
      const routeSrc = fs.readFileSync(path.join(ROOT, 'src/app/api/[[...route]]/route.ts'), 'utf8');
      assert.ok(routeSrc.includes('app.fetch(req)'));
      assert.equal(routeSrc.includes('getApp().fetch'), false);

      for (const relPath of [
        'src/server/security/csrf.ts',
        'src/server/security/cors.ts',
        'src/server/security/hotlink.ts',
        'src/server/storage/s3-storage.ts',
        'src/server/lib/webauthn-rp.ts',
        'src/server/lib/turnstile.ts',
        'workers/media-gateway/src/index.js',
      ]) {
        const content = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
        assert.equal(content.includes('naypict.my.id'), false, `${relPath} must not hardcode naypict.my.id`);
      }

      assert.equal(fs.existsSync(path.join(ROOT, 'src/server/lib/comment-event-hub.ts')), false);
      assert.equal(fs.existsSync(path.join(ROOT, 'package-lock.json')), false);
    });

    it('groups duplicate photos via O(1) cluster map in photo-dedup.ts', async () => {
      invalidateDuplicateGroupsCache();
      const origReadSelect = readOrm.select;
      const origStorageList = storageService.getStorageList;
      const origExifList = exifService.listByPhotoIds;
      const origFileList = fileService.listByPhotoIds;
      const origAlbumMap = albumService.listAlbumMapByPhotoIds;

      const mockPhotos = [
        { photoId: 'p1', name: 'img.jpg', checksum: 'abc123', type: 'image/jpeg', width: 1000, height: 800, size: 5000, takenTime: '2026-01-01T00:00:00Z', status: 1, storageId: 's1' },
        { photoId: 'p2', name: 'img (1).jpg', checksum: 'abc123', type: 'image/jpeg', width: 1000, height: 800, size: 5000, takenTime: '2026-01-01T00:00:00Z', status: 1, storageId: 's1' },
        { photoId: 'p3', name: 'other.jpg', checksum: 'xyz999', type: 'image/jpeg', width: 1000, height: 800, size: 9000, takenTime: '2026-01-02T00:00:00Z', status: 1, storageId: 's1' },
      ];

      readOrm.select = (() => ({
        from: () => ({
          where: () => ({
            orderBy: () => ({
              limit: async () => mockPhotos,
            }),
          }),
        }),
      })) as unknown as typeof readOrm.select;
      storageService.getStorageList = (async () => []) as typeof storageService.getStorageList;
      exifService.listByPhotoIds = (async () => new Map()) as typeof exifService.listByPhotoIds;
      fileService.listByPhotoIds = (async () => new Map()) as typeof fileService.listByPhotoIds;
      albumService.listAlbumMapByPhotoIds = (async () => new Map()) as typeof albumService.listAlbumMapByPhotoIds;

      try {
        const groups = await findDuplicatePhotoGroups({
          stripCopySuffix: (f) => f.replace(/\.[^/.]+$/, '').replace(/\s*\(\d+\)$/, '').toLowerCase(),
          toPhotoVo: (photo) => ({ ...photo, albums: [], preview: '', thumbnail: '', key: null } as any),
        });
        assert.equal(groups.length, 1);
        assert.equal(groups[0].photos.length, 2);
        assert.deepEqual(groups[0].photos.map((p) => p.photoId).sort(), ['p1', 'p2']);
      } finally {
        readOrm.select = origReadSelect;
        storageService.getStorageList = origStorageList;
        exifService.listByPhotoIds = origExifList;
        fileService.listByPhotoIds = origFileList;
        albumService.listAlbumMapByPhotoIds = origAlbumMap;
        invalidateDuplicateGroupsCache();
      }
    });
  });
});
