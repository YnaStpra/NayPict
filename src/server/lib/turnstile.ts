// This module provides server-side verification for Cloudflare Turnstile captcha tokens.

interface TurnstileVerifyResponse {
  success: boolean;
  'error-codes'?: string[];
  challenge_ts?: string;
  hostname?: string;
}

// Verify a Cloudflare Turnstile token against the Cloudflare siteverify endpoint.
export async function verifyTurnstileToken(token: string, remoteIp?: string): Promise<boolean> {
  const secretKey = process.env.TURNSTILE_SECRET_KEY?.trim();

  // If Turnstile secret key is not configured in the environment, bypass verification gracefully (dev/test mode)
  if (!secretKey) {
    return true;
  }

  // If secret key is set but no token was provided, reject
  if (!token?.trim()) {
    return false;
  }

  try {
    const formData = new URLSearchParams();
    formData.append('secret', secretKey);
    formData.append('response', token.trim());
    if (remoteIp && remoteIp !== 'unknown') {
      formData.append('remoteip', remoteIp);
    }

    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: formData,
      signal: AbortSignal.timeout(5000),
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
      },
    });

    if (!response.ok) {
      console.warn('[TURNSTILE] Verification request failed with HTTP status:', response.status);
      return false;
    }

    const outcome = (await response.json()) as TurnstileVerifyResponse;
    if (!outcome.success) {
      console.warn('[TURNSTILE] Verification failed with error codes:', outcome['error-codes']);
      return false;
    }

    // Verify token was solved on an authorized domain to prevent cross-domain token replay
    if (process.env.NODE_ENV === 'production' && outcome.hostname) {
      const allowedHosts: string[] = [];
      const addHost = (raw?: string) => {
        if (!raw?.trim()) return;
        try {
          allowedHosts.push(new URL(raw.includes('://') ? raw.trim() : `https://${raw.trim()}`).hostname.toLowerCase());
        } catch {}
      };
      addHost(process.env.APP_URL);
      addHost(process.env.NEXT_PUBLIC_APP_URL);
      addHost(process.env.NEXT_PUBLIC_SITE_URL);
      addHost(process.env.VERCEL_URL);
      addHost(process.env.VERCEL_PROJECT_PRODUCTION_URL);
      if (process.env.ALLOWED_DOMAINS) {
        process.env.ALLOWED_DOMAINS.split(',').forEach((d) => addHost(d));
      }

      const host = outcome.hostname.toLowerCase();
      const isHostAllowed =
        allowedHosts.length === 0 ||
        allowedHosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));

      if (!isHostAllowed) {
        console.warn(`[TURNSTILE REJECTED] Hostname mismatch: solved on "${outcome.hostname}"`);
        return false;
      }
    }

    return true;
  } catch (err) {
    console.error('[TURNSTILE] Unexpected error during token verification:', err);
    return false;
  }
}
