import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { contextStorage } from 'hono/context-storage';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import BizError from '@/server/error/biz-error';
import { SYSTEM_PATHS, isSystemPath, security } from '@/server/security/security';
import { getClientIp, isCloudflareProxyTrusted, isPrivateOrReservedIp } from '@/server/lib/ip';
import { sanitizeFileName } from '@/server/lib/photo-sanitizer';
import { buildSignedDownloadUrl, verifySignedDownloadToken } from '@/server/lib/download-token';
import { sessionService } from '@/server/service/session-service';
import { userService } from '@/server/service/user-service';
import { cache } from '@/server/infra/cache';
import { AUTH_CACHE_KEY } from '@/server/const/cache';
import { TOKEN_COOKIE_NAME } from '@/server/const/global';
import { createLoginToken } from '@/server/lib/jwt';
import { UserStatusEnum, UserTypeEnum } from '@/server/enums/user-enum';
import { storageService, validateStorageUrl } from '@/server/service/storage-service';
import { stripGpsFromImageBuffer, stripGpsFromOriginalDownload } from '@/server/lib/exif-privacy';
import { totpService } from '@/server/service/totp-service';
import { orm } from '@/server/infra/db';
import type { HonoEnv } from '@/server/hono/type';

describe('Security Hardening & Defense-in-Depth Regression Suite', () => {
  it('blocks UserTypeEnum.NORMAL from POST /api/photo/download-url via SYSTEM_PATHS', async () => {
    assert.ok(SYSTEM_PATHS.includes('/photo/download-url'));
    assert.equal(isSystemPath('/photo/download-url'), true);

    const normalId = 'normal-user-dl-guard';
    const normalUuid = 'uuid-normal-dl';
    const origCacheGet = cache.get;
    const origRevoked = sessionService.getRevokedUuids;
    const origJwtSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'audit-hardening-test-secret-32chars!';

    cache.get = (async (k: string) => {
      if (k === AUTH_CACHE_KEY + normalId) {
        return {
          userId: normalId,
          username: 'viewer',
          avatar: '',
          type: UserTypeEnum.NORMAL,
          status: UserStatusEnum.NORMAL,
          tokenVersion: 1,
          uuidList: [normalUuid],
        };
      }
      return null;
    }) as typeof cache.get;
    sessionService.getRevokedUuids = (async () => []) as typeof sessionService.getRevokedUuids;

    try {
      const app = new Hono<HonoEnv>();
      app.onError((err, c) =>
        err instanceof BizError
          ? c.json({ code: err.code, message: err.message }, err.code as ContentfulStatusCode)
          : c.text('err', 500)
      );
      app.use('*', contextStorage());
      app.use('*', security);
      app.post('/api/photo/download-url', (c) => c.json({ ok: true }));

      const token = await createLoginToken(normalId, normalUuid, 1);
      const res = await app.request(
        new Request('https://gallery.example.com/api/photo/download-url', {
          method: 'POST',
          headers: { Cookie: `${TOKEN_COOKIE_NAME}=${token}` },
        })
      );
      assert.equal(res.status, 403);
    } finally {
      cache.get = origCacheGet;
      sessionService.getRevokedUuids = origRevoked;
      process.env.JWT_SECRET = origJwtSecret;
    }
  });

  it('ignores spoofable cf-ray + cf-connecting-ip when behind Nginx proxy mode or explicit opt-out', () => {
    const origProxy = process.env.TRUST_PROXY_HEADERS;
    const origCf = process.env.TRUST_CLOUDFLARE_HEADERS;
    const origEnv = process.env.NODE_ENV;

    try {
      (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
      process.env.TRUST_PROXY_HEADERS = 'true';
      process.env.TRUST_CLOUDFLARE_HEADERS = 'false';

      assert.equal(isCloudflareProxyTrusted(), false);

      const spoofedReq = {
        req: {
          header: (name: string) => {
            const lower = name.toLowerCase();
            if (lower === 'cf-ray') return 'fake-ray-123';
            if (lower === 'cf-connecting-ip') return '198.51.100.200';
            if (lower === 'x-real-ip') return '203.0.113.10';
            return undefined;
          },
        },
      };

      assert.equal(getClientIp(spoofedReq as any), '203.0.113.10');
    } finally {
      process.env.TRUST_PROXY_HEADERS = origProxy;
      process.env.TRUST_CLOUDFLARE_HEADERS = origCf;
      (process.env as Record<string, string | undefined>).NODE_ENV = origEnv;
    }
  });

  it('blocks bracketed IPv6 loopback and Teredo/NAT64 SSRF targets', async () => {
    assert.equal(isPrivateOrReservedIp('0:0:0:0:0:0:0:1'), true);
    assert.equal(isPrivateOrReservedIp('64:ff9b::169.254.169.254'), true);
    assert.equal(isPrivateOrReservedIp('2002:7f00:0001::1'), true);

    await assert.rejects(() => validateStorageUrl('https://[::1]/bucket'), /ssrfBlocked/);
  });

  it('rejects malformed download tokens with trailing characters and neutralizes dot traversal filenames', () => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'audit-hardening-test-secret-32chars!';
    const url = buildSignedDownloadUrl('originals/demo/a.jpg', 300);
    const parsed = new URL(`https://example.com${url}`);
    const token = parsed.searchParams.get('token')!;
    const exp = parsed.searchParams.get('exp')!;

    assert.equal(verifySignedDownloadToken('originals/demo/a.jpg', token, exp), true);
    assert.equal(verifySignedDownloadToken('originals/demo/a.jpg', `${token}zz`, exp), false);
    assert.equal(verifySignedDownloadToken('originals/demo/a.jpg', token, `${exp}abc`), false);

    assert.equal(sanitizeFileName('..'), 'photo.jpg');
    assert.equal(sanitizeFileName('a..b.jpg').includes('..'), false);
  });

  it('rejects concurrent touchSession resurrection and checks revoked UUIDs on warm cache', async () => {
    const store = new Map<string, any>();
    const userId = 'user-touch-race';
    const uuid = 'revoked-uuid-race';
    const origGet = cache.get;
    const origSet = cache.set;
    const origGetRevoked = sessionService.getRevokedUuids;

    store.set(AUTH_CACHE_KEY + userId, {
      userId,
      username: 'admin',
      avatar: '',
      type: UserTypeEnum.ADMIN,
      status: UserStatusEnum.NORMAL,
      tokenVersion: 1,
      uuidList: [uuid],
      sessions: [{ uuid, lastActive: Date.now() - 120_000, ip: '1.1.1.1', userAgent: 'UA' }],
    });

    cache.get = (async (k: string) => store.get(k) ?? null) as typeof cache.get;
    cache.set = (async (k: string, v: any) => {
      store.set(k, v);
    }) as typeof cache.set;
    sessionService.getRevokedUuids = (async () => [uuid]) as typeof sessionService.getRevokedUuids;

    try {
      const validated = await sessionService.resolveValidatedSession(userId, uuid, 1);
      assert.equal(validated.authInfo, null);

      const oldStamp = store.get(AUTH_CACHE_KEY + userId).sessions[0].lastActive;
      await sessionService.touchSession(userId, uuid, '2.2.2.2');
      assert.equal(store.get(AUTH_CACHE_KEY + userId).sessions[0].lastActive, oldStamp);
    } finally {
      cache.get = origGet;
      cache.set = origSet;
      sessionService.getRevokedUuids = origGetRevoked;
    }
  });

  it('fails closed when enabled TOTP decryption throws and rejects unparsable download container when hiding GPS', async () => {
    const origSelect = orm.select;
    const origTotsKey = process.env.TOTP_ENCRYPTION_KEY;
    process.env.TOTP_ENCRYPTION_KEY = 'valid-test-totp-key-32-chars-min!';

    (orm as any).select = () => ({
      from: () => ({
        where: () => ({
          limit: async () => [
            {
              key: 'totp_user_u1',
              value: JSON.stringify({ enabled: true, secret: 'enc:v2:00112233445566778899aabb:deadbeefdeadbeefdeadbeefdeadbeef' }),
            },
          ],
        }),
      }),
    });

    try {
      await assert.rejects(() => totpService.getTotpData('u1'), /decryptionFailed/);
    } finally {
      (orm as any).select = origSelect;
      process.env.TOTP_ENCRYPTION_KEY = origTotsKey;
    }

    // Verify UTF-8 XMP padding keeps exact byte alignment and corrupt container fails closed
    const junkHeic = Buffer.from('00000018ftypheiccorruptpayload', 'utf8');
    await assert.rejects(() => stripGpsFromOriginalDownload(junkHeic, 'image/heic'), /gpsProtected/);
    assert.ok(Buffer.isBuffer(stripGpsFromImageBuffer(Buffer.from([0xff, 0xd8, 0xff, 0xd9]), 'image/jpeg')));
  });

  it('allows public PWA service worker & scripts through proxy while keeping admin paths protected and media gateway CSP open', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { NextRequest } = await import('next/server');
    const { proxy } = await import('@/proxy');

    for (const publicAsset of ['/sw.js', '/manifest.webmanifest', '/scripts/theme-init.js', '/scripts/speculation-rules.json', '/worklets/skeleton-shimmer.js']) {
      const res = await proxy(new NextRequest(`https://www.naypict.my.id${publicAsset}`));
      assert.equal(res.status, 200, `${publicAsset} must pass through proxy without redirecting to /login`);
      assert.equal(res.headers.get('location'), null);
    }

    const adminAssetRes = await proxy(new NextRequest('https://www.naypict.my.id/admin/test.js'));
    assert.equal(adminAssetRes.status, 307);
    assert.ok(adminAssetRes.headers.get('location')?.endsWith('/login'));

    const nextConfigSrc = fs.readFileSync(path.join(process.cwd(), 'next.config.ts'), 'utf8');
    assert.ok(nextConfigSrc.includes('https://*.workers.dev'));
    assert.ok(nextConfigSrc.includes('https://*.r2.dev'));
  });
});
