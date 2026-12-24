import { configured, type VerificationConfig } from './verification.js';

export interface RelayConfig extends VerificationConfig {
  TURN_DAILY_LIMIT?: string;
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
}

const tlsUrls = ['turns:turn.cloudflare.com:5349?transport=tcp', 'turns:turn.cloudflare.com:443?transport=tcp'];
const ttl = 7200;

export function dailyLimit(env: RelayConfig) {
  const limit = Number(env.TURN_DAILY_LIMIT);
  return Number.isSafeInteger(limit) && limit >= 2 && env.TURN_KEY_ID && env.TURN_KEY_API_TOKEN && configured(env)
    ? limit
    : 0;
}

/** Issue a separate grant per socket. Do not pass through arbitrary ICE servers or provider errors. */
export async function grant(env: RelayConfig) {
  if (!dailyLimit(env)) throw new Error('Relay disabled');
  const key = encodeURIComponent(env.TURN_KEY_ID!);
  const response = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${key}/credentials/generate-ice-servers`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ttl }),
    signal: AbortSignal.timeout(10000),
    redirect: 'manual',
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('Relay unavailable');
  const data = await response.json<{ iceServers?: RTCServer[] }>();
  if (Array.isArray(data?.iceServers)) {
    for (const server of data.iceServers) {
      if (!Array.isArray(server?.urls)) continue;
      const { username, credential } = server;
      const urls = tlsUrls.filter((url) => server.urls.includes(url));
      if (urls.length && typeof username === 'string' && username && typeof credential === 'string' && credential)
        return { type: 'credentials', username, credential, urls, ttl };
    }
  }
  throw new Error('No TLS relay available');
}

interface RTCServer {
  urls: string[];
  username?: string;
  credential?: string;
}
