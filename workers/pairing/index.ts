import { DurableObject } from 'cloudflare:workers';
import { dailyLimit, grant, type RelayConfig } from './turn.js';
import { verificationPage, verifyWriter } from './verification.js';

interface Env extends RelayConfig {
  ROOMS: DurableObjectNamespace<PairingRoom>;
  QUOTA: DurableObjectNamespace<RelayQuota>;
  ADMISSION: RateLimit;
}

const headers = { 'Cache-Control': 'no-store' };
const expiresIn = 10 * 60 * 1000;
const maxSignal = 64 * 1024;
const maxFrame = maxSignal + 4096;

function failure(status: number) {
  return new Response(null, { status, headers });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      const site = new URL(env.RECTO_URL);
      const url = new URL(request.url);
      const endpoint = new URL('api/pair', site);
      if (
        site.protocol !== 'https:' &&
        !(site.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(site.hostname))
      )
        return failure(503);
      if (url.origin !== endpoint.origin) return failure(404);
      if (url.pathname === endpoint.pathname + '/verify' && request.method === 'GET') {
        return dailyLimit(env) > 0 ? verificationPage(env) : failure(404);
      }
      if (url.pathname !== endpoint.pathname) return failure(404);
      if (request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket')
        return failure(426);
      // Only Recto may start a browser session. Non-browser clients can forge these headers.
      if (request.headers.get('Origin') !== site.origin || request.headers.get('Sec-Fetch-Site') === 'cross-site')
        return failure(403);
      const room = url.searchParams.get('room');
      const role = url.searchParams.get('role');
      if (url.searchParams.size !== 2 || !room || !/^[\w-]{22}$/.test(room) || (role !== 'host' && role !== 'guest'))
        return failure(400);
      const ip = request.headers.get('CF-Connecting-IP');
      if (!ip && site.protocol === 'https:') return failure(403);
      if (!(await env.ADMISSION.limit({ key: ip ?? 'local' })).success) return failure(429);
      return await env.ROOMS.getByName(room).fetch(request);
    } catch {
      return failure(503);
    }
  },
} satisfies ExportedHandler<Env>;

/** A single SQLite-backed counter for all rooms. Synchronous storage keeps the reservation atomic. */
export class RelayQuota extends DurableObject<Env> {
  reservePair() {
    const day = Math.floor(Date.now() / 86_400_000);
    const { kv } = this.ctx.storage;
    const current = kv.get<{ day: number; count: number }>('grants');
    const count = current?.day === day ? current.count : 0;
    if (count + 2 > dailyLimit(this.env)) return false;
    kv.put('grants', { day, count: count + 2 });
    return true;
  }
}

// Hibernation retains socket attachments. No room details or messages go into durable storage.
interface Seat {
  attempt: string;
  expires: number;
  paired: boolean;
  challenge: string;
  ip: string;
  consent: 'waiting' | 'verifying' | 'verified';
  messages: number;
  windowStart: number;
  burst: number;
}

function seat(ws: WebSocket): Seat {
  return ws.deserializeAttachment();
}

function send(ws: WebSocket, value: unknown) {
  ws.send(JSON.stringify(value));
}

function refuse(socket: WebSocket, code: number, message: string) {
  socket.accept();
  send(socket, { type: 'error', message });
  socket.close(code, message);
}

function decode(message: string | ArrayBuffer) {
  if (typeof message !== 'string' || message.length > maxFrame || new TextEncoder().encode(message).length > maxFrame)
    return;
  try {
    const packet: unknown = JSON.parse(message);
    if (!packet || typeof packet !== 'object' || !('type' in packet)) return;
    const size = Object.keys(packet).length;
    if (
      packet.type === 'relay' &&
      size === 2 &&
      'token' in packet &&
      typeof packet.token === 'string' &&
      packet.token.length > 0 &&
      packet.token.length <= 2048
    )
      return { type: 'relay', token: packet.token } as const;
    if (
      packet.type === 'signal' &&
      size === 2 &&
      'data' in packet &&
      typeof packet.data === 'string' &&
      packet.data.length <= maxSignal &&
      /^[\w-]+$/.test(packet.data)
    )
      return { type: 'signal', data: packet.data } as const;
  } catch {
    // Unknown frames are never forwarded.
  }
}

export class PairingRoom extends DurableObject<Env> {
  override async fetch(request: Request) {
    const { 0: client, 1: server } = new WebSocketPair();
    const isHost = new URL(request.url).searchParams.get('role') === 'host';
    const host = this.ctx.getWebSockets('host').find((ws) => ws.readyState === WebSocket.OPEN);
    const now = Date.now();
    if (host && seat(host).expires <= now) {
      this.end(host, 4410, 'Invitation expired.');
      refuse(server, 4410, 'Invitation expired.');
    } else if (host && (isHost || seat(host).paired)) {
      refuse(server, 4409, 'This room is already occupied.');
    } else if (isHost) {
      const expires = now + expiresIn;
      this.ctx.acceptWebSocket(server, ['host']);
      server.serializeAttachment({
        attempt: crypto.randomUUID(),
        expires,
        paired: false,
        challenge: crypto.randomUUID(),
        ip: request.headers.get('CF-Connecting-IP') ?? '',
        consent: 'waiting',
        messages: 0,
        windowStart: now,
        burst: 0,
      } satisfies Seat);
      // Reserve the host seat synchronously, including while the alarm write is in flight.
      send(server, { type: 'ready' });
      await this.ctx.storage.setAlarm(expires);
    } else if (!host) {
      refuse(server, 4404, 'The host is unavailable or the invitation has expired.');
    } else {
      const pair = { ...seat(host), paired: true };
      this.ctx.acceptWebSocket(server, ['guest']);
      host.serializeAttachment(pair);
      server.serializeAttachment({
        ...pair,
        challenge: crypto.randomUUID(),
        ip: request.headers.get('CF-Connecting-IP') ?? '',
      } satisfies Seat);
      const turn = dailyLimit(this.env) > 0;
      for (const ws of [host, server]) {
        send(ws, { type: 'paired', turn, ...(turn && { challenge: seat(ws).challenge }) });
      }
    }
    return new Response(null, { status: 101, webSocket: client, headers });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    const current = seat(ws);
    const now = Date.now();
    if (now >= current.expires) return this.end(ws, 4410, 'Invitation expired.');
    const peer = this.ctx
      .getWebSockets()
      .find((other) => other !== ws && other.readyState === WebSocket.OPEN && seat(other).attempt === current.attempt);
    if (!peer || !current.paired) return this.end(ws, 4400, 'Peer unavailable.');
    if (now - current.windowStart >= 10000) {
      current.windowStart = now;
      current.burst = 0;
    }
    if (++current.burst > 60 || ++current.messages > 240) return this.end(ws, 4429, 'Too many pairing messages.');
    const packet = decode(message);
    if (!packet) return this.end(ws, 4400, 'Invalid pairing message.');
    if (packet.type === 'signal') {
      ws.serializeAttachment(current);
      return send(peer, packet);
    }
    if (!dailyLimit(this.env)) return this.end(ws, 4403, 'Relay disabled.');
    if (current.consent !== 'waiting') return this.end(ws, 4400, 'Duplicate relay request.');
    // Consume this seat's challenge before awaiting Siteverify. Never persist the token.
    current.consent = 'verifying';
    ws.serializeAttachment(current);
    const active = () =>
      Date.now() < current.expires && ws.readyState === WebSocket.OPEN && peer.readyState === WebSocket.OPEN;
    const valid = await verifyWriter(this.env, packet.token, current.challenge, current.ip);
    if (!active()) return;
    if (!valid) return this.end(ws, 4403, 'Relay verification failed. Try pairing again.');
    // Other events may have run during verification. Only the second successful
    // verification reserves quota, including when both requests arrive together.
    const verified = seat(ws);
    verified.consent = 'verified';
    ws.serializeAttachment(verified);
    if (seat(peer).consent !== 'verified') return;
    try {
      if (!(await this.env.QUOTA.getByName('daily').reservePair())) return this.end(ws, 4429, 'Relay limit reached.');
      if (!active()) return;
      const [own, other] = await Promise.all([grant(this.env), grant(this.env)]);
      if (!active()) return;
      send(ws, own);
      send(peer, other);
    } catch {
      this.end(ws, 4503, 'Relay unavailable. Retry direct pairing.');
    }
  }

  override alarm() {
    for (const ws of this.ctx.getWebSockets()) {
      if (seat(ws).expires <= Date.now()) this.end(ws, 4410, 'Invitation expired.');
    }
  }

  override webSocketClose(ws: WebSocket) {
    ws.close(1000);
    this.end(ws, 1000, 'Pairing finished.');
  }

  override webSocketError(ws: WebSocket) {
    this.end(ws, 4503, 'Pairing interrupted.');
  }

  private end(ws: WebSocket, code: number, message: string) {
    const { attempt } = seat(ws);
    for (const socket of this.ctx.getWebSockets()) {
      if (socket.readyState !== WebSocket.OPEN || seat(socket).attempt !== attempt) continue;
      if (code !== 1000) send(socket, { type: 'error', message });
      socket.close(code, message);
    }
  }
}
