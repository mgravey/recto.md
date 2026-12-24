import { afterEach, expect, it, vi } from 'vitest';
import worker, { PairingRoom, RelayQuota } from './index.js';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      protected ctx: DurableObjectState,
      protected env: unknown,
    ) {}
  },
}));

const origin = 'https://recto.md';
const id = 'a'.repeat(22);
const endpoint = origin + '/api/pair?room=' + id + '&role=';
function relay(ws: Socket) {
  const challenge = (ws.attachment as { challenge: string }).challenge;
  return JSON.stringify({ type: 'relay', token: 'proof-' + challenge });
}
const tls = 'turns:turn.cloudflare.com:443?transport=tcp';
const enabled = {
  RECTO_URL: origin + '/',
  TURNSTILE_SITE_KEY: 'test-site',
  TURNSTILE_SECRET: 'private-secret',
  TURN_KEY_ID: 'test-key',
  TURN_KEY_API_TOKEN: 'test-secret',
  TURN_DAILY_LIMIT: '2',
};
type Env = Parameters<typeof worker.fetch>[1];

function request(role = 'host', url = endpoint, headers?: Record<string, string>) {
  return new Request(url + role, {
    headers: { Upgrade: 'websocket', Origin: origin, 'CF-Connecting-IP': '192.0.2.1', ...headers },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('validates upgrades, fixed origin, room ID and role before touching any room', async () => {
  const forward = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  const getByName = vi.fn(() => ({ fetch: forward }));
  const limit = vi.fn().mockResolvedValue({ success: true });
  const env = { RECTO_URL: origin + '/', ROOMS: { getByName }, ADMISSION: { limit } } as unknown as Env;
  for (const invalid of [
    new Request(endpoint + 'host'),
    request('observer'),
    request('host&role=guest'),
    request('host', endpoint.replace(id, 'a')),
    request('host', endpoint.replace('/pair', '/pair2')),
    request('host', endpoint.replace('recto.md', 'other.test')),
    request('host', endpoint, { Origin: 'https://evil.test' }),
    request('host', endpoint, { Origin: 'https://other.recto.md' }),
    request('host', endpoint, { Origin: 'http://recto.md' }),
    request('host', endpoint, { Origin: 'null' }),
    request('host', endpoint, { 'Sec-Fetch-Site': 'cross-site' }),
    request('host', endpoint, { 'CF-Connecting-IP': '' }),
  ]) {
    const response = await worker.fetch(invalid, env);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  }
  expect(limit).not.toHaveBeenCalled();
  limit.mockResolvedValueOnce({ success: false }).mockRejectedValueOnce(new Error('unavailable'));
  expect((await worker.fetch(request(), env)).status).toBe(429);
  expect((await worker.fetch(request(), env)).status).toBe(503);
  expect(getByName).not.toHaveBeenCalled();
  expect((await worker.fetch(request(), env)).status).toBe(204);
  expect(limit).toHaveBeenLastCalledWith({ key: '192.0.2.1' });
  expect(getByName).toHaveBeenCalledWith(id);
});

class Socket {
  static OPEN = 1;
  readyState = Socket.OPEN;
  messages: unknown[] = [];
  closeCode?: number;
  attachment?: unknown;
  accept() {}
  close(code: number) {
    this.closeCode = code;
    this.readyState = 3;
  }
  send(data: string) {
    this.messages.push(JSON.parse(data));
  }
  serializeAttachment(data: unknown) {
    this.attachment = structuredClone(data);
  }
  deserializeAttachment() {
    return structuredClone(this.attachment);
  }
}

function runtime(turn = enabled) {
  const entries = new Map<string, unknown>();
  const kv = { get: entries.get.bind(entries), put: entries.set.bind(entries) };
  const quota = new RelayQuota({ storage: { kv } } as unknown as DurableObjectState, turn as Env);
  const reservePair = vi.fn(() => quota.reservePair());
  const env = { ...turn, QUOTA: { getByName: () => ({ reservePair }) } } as unknown as Env;
  const sockets = new Map<Socket, string>();
  const setAlarm = vi.fn().mockResolvedValue(undefined);
  const ctx = {
    storage: { setAlarm },
    getWebSockets: (role?: string) => [...sockets.keys()].filter((ws) => !role || sockets.get(ws) === role),
    acceptWebSocket: (ws: Socket, [role]: [string]) => sockets.set(ws, role),
  } as unknown as DurableObjectState;
  vi.stubGlobal('WebSocket', Socket);
  // Node's Response rejects 101. Delegate all ordinary HTTP responses to the real implementation.
  const BaseResponse = Response;
  vi.stubGlobal(
    'Response',
    class {
      static json = BaseResponse.json.bind(BaseResponse);
      constructor(body: BodyInit | null, init: ResponseInit) {
        if (init.status !== 101) return new BaseResponse(body, init);
      }
    },
  );
  const opened: Socket[] = [];
  vi.stubGlobal(
    'WebSocketPair',
    class {
      0 = new Socket();
      1 = new Socket();
      constructor() {
        opened.push(this[1]);
      }
    },
  );
  const api = vi.fn<typeof fetch>();
  const siteverify = vi.fn<typeof fetch>(async (_url, init) => {
    const body = init?.body as URLSearchParams;
    expect(body.get('secret')).toBe('private-secret');
    expect(body.get('remoteip')).toBe('192.0.2.1');
    return Response.json({
      success: true,
      action: 'relay',
      hostname: 'recto.md',
      cdata: body.get('response')?.slice(6),
    });
  });
  vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
    url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify' ? siteverify(url, init) : api(url, init),
  );
  // Recreate the object for every event so hibernation cannot hide lost state.
  const room = () => new PairingRoom(ctx, env);
  const open = async (role: 'host' | 'guest') => {
    const index = opened.length;
    await room().fetch(request(role));
    return opened[index]!;
  };
  const message = (ws: Socket, frame: string | ArrayBuffer) =>
    room().webSocketMessage(ws as unknown as WebSocket, frame);
  const close = (ws: Socket) => room().webSocketClose(ws as unknown as WebSocket);
  return { open, message, close, api, siteverify, reservePair, setAlarm, room };
}

function grant(username: string, url = tls) {
  return Response.json({
    iceServers: [
      { urls: ['stun:stun.cloudflare.com:3478'] },
      {
        username,
        credential: 'temporary',
        urls: [url, 'turn:turn.cloudflare.com:3478?transport=udp', 'turns:other.test:443?transport=tcp'],
      },
    ],
  });
}

it('pairs exactly two sockets, forwards only signaling and ends both when one leaves', async () => {
  const { open, message, close, api, setAlarm } = runtime();
  expect((await open('guest')).closeCode).toBe(4404);
  const host = await open('host');
  expect(host.messages).toEqual([{ type: 'ready' }]);
  expect(setAlarm).toHaveBeenCalledOnce();
  expect((await open('host')).closeCode).toBe(4409);
  const guest = await open('guest');
  expect((await open('guest')).closeCode).toBe(4409);
  const signal = { type: 'signal', data: 'opaque' };
  await message(host, JSON.stringify(signal));
  expect(guest.messages).toEqual([{ type: 'paired', turn: true, challenge: expect.any(String) }, signal]);
  await message(guest, JSON.stringify(signal));
  expect(host.messages).toEqual([
    { type: 'ready' },
    { type: 'paired', turn: true, challenge: expect.any(String) },
    signal,
  ]);
  close(guest);
  expect(host.closeCode).toBe(1000);
  expect(api).not.toHaveBeenCalled();
});

it('expires open rooms without persisting payloads and isolates late closes from newer attempts', async () => {
  vi.useFakeTimers();
  const { open, room, close } = runtime();
  const host = await open('host');
  const guest = await open('guest');
  vi.advanceTimersByTime(600000);
  room().alarm();
  expect(host.closeCode).toBe(4410);
  expect(guest.closeCode).toBe(4410);
  const next = await open('host');
  close(guest);
  expect(next.closeCode).toBeUndefined();
});

it('reserves the host before awaiting alarm storage', async () => {
  const { open, setAlarm } = runtime();
  const [first, second] = await Promise.all([open('host'), open('host')]);
  expect(first.messages).toEqual([{ type: 'ready' }]);
  expect(second.closeCode).toBe(4409);
  expect(setAlarm).toHaveBeenCalledOnce();
});

it.each([
  new ArrayBuffer(16),
  '{',
  '{"type":"relay"}',
  '{"type":"relay","token":""}',
  JSON.stringify({ type: 'relay', token: 'x'.repeat(2049) }),
  '{"type":"credentials"}',
  '{"type":"relay","username":"ignored"}',
  '{"type":"signal","data":"invalid!"}',
  JSON.stringify({ type: 'signal', data: 'x'.repeat(65537) }),
  JSON.stringify({ type: 'signal', data: 'ø'.repeat(33000) }),
])('rejects invalid and oversized frames %#', async (frame) => {
  const { open, message, api } = runtime();
  const host = await open('host');
  const guest = await open('guest');
  await message(guest, frame);
  expect(host.closeCode).toBe(4400);
  expect(api).not.toHaveBeenCalled();
});

it('limits signaling bursts', async () => {
  const { open, message } = runtime();
  const host = await open('host');
  const guest = await open('guest');
  for (let i = 0; i < 61; i++) await message(guest, '{"type":"signal","data":"x"}');
  expect(host.closeCode).toBe(4429);
});

it('issues different TLS-only grants to the two consenting sockets exactly once', async () => {
  const hostKey = grant('host'),
    guestKey = grant('guest');
  const { open, message, api, reservePair } = runtime();
  const host = await open('host');
  const guest = await open('guest');
  await message(host, relay(host));
  expect(api).not.toHaveBeenCalled();
  expect(reservePair).not.toHaveBeenCalled();
  api.mockResolvedValueOnce(guestKey).mockResolvedValueOnce(hostKey);
  await message(guest, relay(guest));
  for (const [ws, username] of [
    [host, 'host'],
    [guest, 'guest'],
  ] as const) {
    expect(ws.messages.at(-1)).toEqual({
      type: 'credentials',
      ttl: 7200,
      username,
      credential: 'temporary',
      urls: [tls],
    });
  }
  expect(api).toHaveBeenCalledWith(
    'https://rtc.live.cloudflare.com/v1/turn/keys/test-key/credentials/generate-ice-servers',
    expect.objectContaining({
      method: 'POST',
      body: '{"ttl":7200}',
      redirect: 'manual',
      cache: 'no-store',
      headers: expect.objectContaining({ Authorization: 'Bearer test-secret' }),
    }),
  );
  await message(guest, relay(guest));
  expect(api).toHaveBeenCalledTimes(2);
  expect(reservePair).toHaveBeenCalledOnce();
});

it('keeps TURN disabled when the limit is zero', async () => {
  const { open, message, api } = runtime({ ...enabled, TURN_DAILY_LIMIT: '0' });
  const host = await open('host');
  const guest = await open('guest');
  expect(guest.messages[0]).toEqual({ type: 'paired', turn: false });
  await message(host, relay(host));
  expect(host.closeCode).toBe(4403);
  expect(api).not.toHaveBeenCalled();
});

it('discards late credentials after a socket closes during issuance', async () => {
  const first = grant('first'),
    second = grant('second');
  const { open, message, close, api } = runtime();
  const host = await open('host');
  const guest = await open('guest');
  api
    .mockImplementationOnce(async () => {
      close(host);
      return first;
    })
    .mockResolvedValueOnce(second);
  await message(host, relay(host));
  await message(guest, relay(guest));
  expect(api).toHaveBeenCalledTimes(2);
  expect(guest.closeCode).toBe(1000);
  expect(JSON.stringify([...host.messages, ...guest.messages])).not.toContain('credentials');
});

it('reserves two daily slots atomically and refuses excess or failed reservations', async () => {
  vi.useFakeTimers();
  const { open, message, reservePair, api } = runtime();
  expect(reservePair()).toBe(true);
  expect(reservePair()).toBe(false);
  const host = await open('host');
  const guest = await open('guest');
  await Promise.all([message(host, relay(host)), message(guest, relay(guest))]);
  expect(host.closeCode).toBe(4429);
  vi.advanceTimersByTime(86400000);
  expect(reservePair()).toBe(true);
  reservePair.mockImplementationOnce(() => {
    throw new Error('unavailable');
  });
  const next = await open('host');
  const peer = await open('guest');
  await message(next, relay(next));
  await message(peer, relay(peer));
  expect(peer.closeCode).toBe(4503);
  expect(api).not.toHaveBeenCalled();
});

it('never returns a partial grant or provider error if the TLS route is unavailable', async () => {
  const good = grant('good'),
    bad = grant('private', 'turn:turn.cloudflare.com:3478');
  const { open, message, api } = runtime();
  const host = await open('host');
  const guest = await open('guest');
  api.mockResolvedValueOnce(good).mockResolvedValueOnce(bad);
  await message(host, relay(host));
  await message(guest, relay(guest));
  expect(guest.closeCode).toBe(4503);
  expect(JSON.stringify([...host.messages, ...guest.messages])).not.toMatch(
    /credentials|temporary|private|good|test-secret/,
  );
});

it('serves the same-origin verification frame without exposing secrets or a reusable grant', async () => {
  const url = origin + '/api/pair/verify';
  const page = await worker.fetch(new Request(url), enabled as Env);
  expect(page.status).toBe(200);
  expect(page.headers.get('Cache-Control')).toBe('no-store');
  expect(page.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'self'");
  const html = await page.text();
  expect(html).toContain('test-site');
  expect(html).toContain('cData: challenge');
  expect(html).not.toMatch(/test-secret|private-secret|test-key/);
  for (const changed of [
    { TURNSTILE_SITE_KEY: "bad'site" },
    { TURNSTILE_SECRET: '' },
    { TURN_DAILY_LIMIT: '0' },
    { TURN_KEY_ID: '' },
    { TURN_KEY_API_TOKEN: '' },
  ]) {
    const unavailable = await worker.fetch(new Request(url), { ...enabled, ...changed } as Env);
    expect(unavailable.status).toBe(404);
  }
  expect((await worker.fetch(new Request('https://evil.test/api/pair/verify'), enabled as Env)).status).toBe(404);
});

it.each([
  { success: false },
  { success: 1 },
  { hostname: 'other.recto.md' },
  { hostname: 'example.org' },
  { action: 'signup' },
  { cdata: 'expired' },
])('rejects invalid proof %j before reserving quota', async (override) => {
  const { open, message, siteverify, reservePair, api } = runtime();
  const host = await open('host'),
    guest = await open('guest');
  await message(host, relay(host));
  siteverify.mockResolvedValueOnce(
    Response.json({
      success: true,
      hostname: 'recto.md',
      action: 'relay',
      cdata: (guest.attachment as { challenge: string }).challenge,
      ...override,
    }),
  );
  await message(guest, relay(guest));
  expect(guest.closeCode).toBe(4403);
  expect(api).not.toHaveBeenCalled();
  expect(reservePair).not.toHaveBeenCalled();
});

it('binds one proof to one seat even when a duplicated token is reported valid by Siteverify', async () => {
  const { open, message, siteverify, reservePair } = runtime();
  const host = await open('host'),
    guest = await open('guest');
  expect(relay(host)).not.toBe(relay(guest));
  await message(host, relay(host));
  await message(guest, relay(host));
  expect(siteverify).toHaveBeenCalledTimes(2);
  expect(guest.closeCode).toBe(4403);
  expect(reservePair).not.toHaveBeenCalled();
  expect(JSON.stringify([host.attachment, guest.attachment, host.messages, guest.messages])).not.toContain('proof-');
});

it('fails closed on Siteverify outages and never grants twice for concurrent approvals', async () => {
  const { open, message, siteverify, reservePair, api } = runtime();
  const host = await open('host');
  await open('guest');
  siteverify.mockRejectedValueOnce(new Error('offline'));
  await message(host, relay(host));
  expect(host.closeCode).toBe(4403);
  expect(reservePair).not.toHaveBeenCalled();
  const a = await open('host'),
    b = await open('guest');
  api.mockResolvedValueOnce(grant('a')).mockResolvedValueOnce(grant('b'));
  await Promise.all([message(a, relay(a)), message(b, relay(b))]);
  expect(reservePair).toHaveBeenCalledOnce();
  expect(api).toHaveBeenCalledTimes(2);
});

it('rejects a repeated request while that seat is being verified', async () => {
  const { open, message, siteverify, reservePair } = runtime();
  const host = await open('host'),
    guest = await open('guest');
  await message(guest, relay(guest));
  await Promise.all([message(host, relay(host)), message(host, relay(host))]);
  expect(host.closeCode).toBe(4400);
  expect(siteverify).toHaveBeenCalledTimes(2);
  expect(reservePair).not.toHaveBeenCalled();
});
