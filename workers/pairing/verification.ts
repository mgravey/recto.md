/** Only relay requests load Cloudflare's browser challenge. Keep all external scripts
 * off the editor pages and never put a verification token into a URL. */
export interface VerificationConfig {
  RECTO_URL: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
}

const action = 'relay';

export function configured(env: VerificationConfig) {
  return Boolean(
    env.TURNSTILE_SECRET &&
    env.TURNSTILE_SITE_KEY &&
    /^[a-zA-Z0-9_-]{1,128}$/.test(env.TURNSTILE_SITE_KEY) &&
    new URL(env.RECTO_URL).protocol === 'https:',
  );
}

export function verificationPage(env: VerificationConfig) {
  const nonce = crypto.randomUUID();
  const challenges = 'https://challenges.cloudflare.com';
  const policy = [
    "default-src 'none'",
    "frame-ancestors 'self'",
    "form-action 'none'",
    "base-uri 'none'",
    `script-src 'nonce-${nonce}' ${challenges}`,
    `frame-src ${challenges}`,
    `connect-src ${challenges}`,
  ].join('; ');
  return new Response(
    `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Verify relay access</title></head>
<body><div id="check"></div>
<script nonce="${nonce}">
  const challenge = location.hash.slice(1);
  history.replaceState(null, '', location.pathname);
  let completed = false;
  function finish(token) {
    if (completed) return;
    completed = true;
    parent.postMessage({type:'recto-relay-check', challenge, token}, location.origin);
  }
  function render() {
    window.turnstile.render('#check', {
      sitekey: '${env.TURNSTILE_SITE_KEY}', action: '${action}', cData: challenge,
      callback: finish, 'error-callback': () => finish(), 'expired-callback': () => finish(),
      'timeout-callback': () => finish(), retry: 'never'
    });
  }
  if (parent !== window && /^[a-f0-9-]{36}$/.test(challenge)) {
    const script = document.createElement('script');
    script.src = '${challenges}/turnstile/v0/api.js?render=explicit&onload=render';
    script.nonce = document.currentScript.nonce;
    script.onerror = () => finish();
    document.head.appendChild(script);
  }
</script></body></html>`,
    {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': policy,
        'X-Frame-Options': 'SAMEORIGIN',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
      },
    },
  );
}

export async function verifyWriter(env: VerificationConfig, token: string, challenge: string, ip: string) {
  if (!configured(env) || !token || token.length > 2048 || !challenge || !ip) return false;
  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
      body: new URLSearchParams({ secret: env.TURNSTILE_SECRET!, response: token, remoteip: ip }),
    });
    if (!response.ok) return false;
    const result = await response.json<{ success: boolean; hostname: string; action: string; cdata: string }>();
    return (
      result.success === true &&
      result.hostname === new URL(env.RECTO_URL).hostname &&
      result.action === action &&
      result.cdata === challenge
    );
  } catch {
    return false;
  }
}
