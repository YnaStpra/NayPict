import { Hono, Context } from 'hono';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import result from '@/server/model/result';
import { getUserId } from '@/server/security/context';
import { getClientIp } from '@/server/lib/ip';
import { logSecurityAudit } from '@/server/lib/audit';
import { resolveWebauthnRpConfig } from '@/server/lib/webauthn-rp';
import { sudoService } from '@/server/service/sudo-service';
import { webauthnService } from '@/server/service/webauthn-service';
import { loginRateLimiter, sudoRateLimiter } from '@/server/lib/rate-limiter';
import { setLoginAuthCookies } from '@/server/api/login-api';
import type { HonoEnv } from '../hono/type';

async function enforceWebauthnWriteRateLimit(c: Context, userId: string): Promise<Response | null> {
  const clientIp = getClientIp(c);
  const limitCheck = await sudoRateLimiter.consume(`${userId}:${clientIp}`);
  if (!limitCheck.allowed) {
    c.header('Retry-After', String(Math.ceil(limitCheck.resetMs / 1000)));
    return c.json(result.fail('Too many passkey management attempts. Please try again later.', 429), 429);
  }
  return null;
}

export function registerWebauthnApi(app: Hono<HonoEnv>) {
  // List registered passkeys for the current authenticated user
  app.get('/webauthn/credentials', async (c: Context) => {
    const userId = getUserId();
    if (!userId) {
      return c.json(result.fail('login.unauthorized', 401), 401);
    }
    const data = await webauthnService.listCredentials(userId);
    return c.json(result.ok(data));
  });

  // Generate WebAuthn attestation options (Guarded by Administrative Sudo Mode)
  app.post('/webauthn/register/options', async (c: Context) => {
    const userId = getUserId();
    await sudoService.requireSudo(userId);
    const limited = await enforceWebauthnWriteRateLimit(c, userId!);
    if (limited) return limited;

    const rp = resolveWebauthnRpConfig(c);
    const options = await webauthnService.createRegistrationOptions(userId!, rp);
    return c.json(result.ok(options));
  });

  // Verify WebAuthn attestation response and store passkey (Guarded by Administrative Sudo Mode)
  app.post('/webauthn/register/verify', async (c: Context) => {
    const userId = getUserId();
    await sudoService.requireSudo(userId);
    const limited = await enforceWebauthnWriteRateLimit(c, userId!);
    if (limited) return limited;

    const body = await c.req.json<{ response: RegistrationResponseJSON; name?: string }>();
    const credential = await webauthnService.verifyAndSaveRegistration(userId!, body.response, body.name);

    logSecurityAudit({
      action: 'WEBAUTHN_PASSKEY_REGISTER',
      userId,
      clientIp: getClientIp(c),
      targetId: credential.id,
      details: { name: credential.name, deviceType: credential.deviceType },
    });

    return c.json(result.ok(credential));
  });

  // Delete a registered passkey by ID (Guarded by Administrative Sudo Mode + ownership check)
  app.post('/webauthn/credential/delete', async (c: Context) => {
    const userId = getUserId();
    await sudoService.requireSudo(userId);
    const limited = await enforceWebauthnWriteRateLimit(c, userId!);
    if (limited) return limited;

    const { id } = await c.req.json<{ id: string }>();
    await webauthnService.deleteCredential(id, userId!);

    logSecurityAudit({
      action: 'WEBAUTHN_PASSKEY_DELETE',
      userId,
      clientIp: getClientIp(c),
      targetId: id,
    });

    return c.json(result.ok());
  });

  // Public WebAuthn authentication challenge (rate-limited)
  app.post('/webauthn/login/options', async (c: Context) => {
    const clientIp = getClientIp(c);
    const limitCheck = await loginRateLimiter.consume(clientIp);
    if (!limitCheck.allowed) {
      c.header('Retry-After', String(Math.ceil(limitCheck.resetMs / 1000)));
      return c.json(result.fail('Too many authentication attempts. Please try again later.', 429), 429);
    }

    const body = await c.req.json<{ username?: string }>().catch(() => ({ username: undefined }));
    const rp = resolveWebauthnRpConfig(c);
    const data = await webauthnService.createAuthenticationOptions(rp, clientIp, body.username);
    return c.json(result.ok(data));
  });

  // Public WebAuthn assertion verification and cookie session issuance
  app.post('/webauthn/login/verify', async (c: Context) => {
    const clientIp = getClientIp(c);
    const userAgent = c.req.header('user-agent') || 'unknown';
    const acceptLanguage = c.req.header('accept-language') || '';
    const body = await c.req.json<{
      challengeToken: string;
      response: AuthenticationResponseJSON;
      turnstileToken?: string;
    }>();

    const data = await webauthnService.verifyAuthentication(body, clientIp, { userAgent, acceptLanguage });
    if (data.token) {
      setLoginAuthCookies(c, data.token);
    }

    return c.json(result.ok({ user: data.user, isNewDevice: data.isNewDevice }));
  });
}
