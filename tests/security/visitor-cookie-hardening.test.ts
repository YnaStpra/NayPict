import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import {
  VISITOR_COOKIE_NAME,
  resolveSignedVisitorId,
  signVisitorId,
  verifySignedVisitorId,
} from '@/server/lib/visitor-cookie';

const env = process.env as Record<string, string | undefined>;
const ORIGINAL_SECRET = env.JWT_SECRET;
const ORIGINAL_NODE_ENV = env.NODE_ENV;

function restoreEnv() {
  env.JWT_SECRET = ORIGINAL_SECRET;
  env.NODE_ENV = ORIGINAL_NODE_ENV;
}

// Run resolveSignedVisitorId inside a real Hono request and return the resolved ID plus Set-Cookie header.
async function resolveWithCookie(cookie?: string) {
  const app = new Hono();
  let resolved = '';
  app.get('/', (c) => {
    resolved = resolveSignedVisitorId(c, 'attacker-chosen-id');
    return c.text('ok');
  });
  const res = await app.request('https://gallery.example.com/', {
    headers: cookie ? { Cookie: cookie } : {},
  });
  return { resolved, setCookie: res.headers.get('set-cookie') || '' };
}

describe('Visitor Cookie HMAC Fail-Closed Suite', () => {
  afterEach(restoreEnv);

  it('throws when signing and rejects verification in production without JWT_SECRET', () => {
    env.JWT_SECRET = 'visitor-cookie-test-secret-32-chars!!';
    const signed = signVisitorId('vid_prod_check');

    delete env.JWT_SECRET;
    env.NODE_ENV = 'production';

    assert.throws(() => signVisitorId('vid_prod_check'), /JWT_SECRET must be configured/);
    assert.equal(verifySignedVisitorId(signed), null);
  });

  it('treats whitespace-only JWT_SECRET as missing in production', () => {
    env.JWT_SECRET = '   ';
    env.NODE_ENV = 'production';
    assert.throws(() => signVisitorId('vid_blank_secret'), /JWT_SECRET must be configured/);
  });

  it('rejects empty, non-string, and malformed cookie values', () => {
    env.JWT_SECRET = 'visitor-cookie-test-secret-32-chars!!';
    const malformed: unknown[] = [undefined, null, '', '   ', 'no-dot-here', '.', 'vid.', '.sig', 123, {}];
    for (const value of malformed) {
      assert.equal(verifySignedVisitorId(value as string), null, `expected null for ${JSON.stringify(value)}`);
    }
  });

  it('rejects values with extra dot segments', () => {
    env.JWT_SECRET = 'visitor-cookie-test-secret-32-chars!!';
    const signed = signVisitorId('vid_segments');
    assert.equal(verifySignedVisitorId(`${signed}.extra`), null);
    assert.equal(verifySignedVisitorId(`prefix.${signed}`), null);
  });

  it('rejects truncated, extended, and tampered signatures', () => {
    env.JWT_SECRET = 'visitor-cookie-test-secret-32-chars!!';
    const signed = signVisitorId('vid_tamper');
    const [vid, sig] = signed.split('.');

    assert.equal(verifySignedVisitorId(`${vid}.${sig.slice(0, -1)}`), null);
    assert.equal(verifySignedVisitorId(`${vid}.${sig}A`), null);

    const flipped = sig[0] === 'A' ? `B${sig.slice(1)}` : `A${sig.slice(1)}`;
    assert.equal(verifySignedVisitorId(`${vid}.${flipped}`), null);
    assert.equal(verifySignedVisitorId(`vid_other.${sig}`), null);
    assert.equal(verifySignedVisitorId(signed), 'vid_tamper');
  });

  it('invalidates cookies signed before a JWT_SECRET rotation', () => {
    env.JWT_SECRET = 'visitor-cookie-secret-before-rotation!';
    const signedOld = signVisitorId('vid_rotation');

    env.JWT_SECRET = 'visitor-cookie-secret-after-rotation!!';
    assert.equal(verifySignedVisitorId(signedOld), null);
    assert.equal(verifySignedVisitorId(signVisitorId('vid_rotation')), 'vid_rotation');
  });

  it('mints a fresh ID for unsigned or forged cookies and never adopts the client-supplied ID', async () => {
    env.JWT_SECRET = 'visitor-cookie-test-secret-32-chars!!';

    const forged = await resolveWithCookie(`${VISITOR_COOKIE_NAME}=attacker-chosen-id.forgedsignature`);
    assert.notEqual(forged.resolved, 'attacker-chosen-id');
    assert.ok(forged.resolved.length >= 8);
    assert.ok(forged.setCookie.includes(`${VISITOR_COOKIE_NAME}=${forged.resolved}.`));

    const unsigned = await resolveWithCookie(`${VISITOR_COOKIE_NAME}=attacker-chosen-id`);
    assert.notEqual(unsigned.resolved, 'attacker-chosen-id');
  });

  it('renews valid cookies with HttpOnly, SameSite=Lax, and Secure in production', async () => {
    env.JWT_SECRET = 'visitor-cookie-test-secret-32-chars!!';
    env.NODE_ENV = 'production';

    const signed = signVisitorId('vid_renew');
    const { resolved, setCookie } = await resolveWithCookie(`${VISITOR_COOKIE_NAME}=${signed}`);

    assert.equal(resolved, 'vid_renew');
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Lax/i);
    assert.match(setCookie, /Secure/i);
    assert.match(setCookie, /Path=\//);
  });
});
