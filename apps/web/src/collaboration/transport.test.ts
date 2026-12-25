import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invitation, parseInvitation, seal, ticket, unseal, verificationCode } from './crypto.js';
import { isManualInvite, PairTransport, type PairState } from './transport.js';
import { parseTurn } from './transport-peer.js';
import * as devices from './trusted-devices.js';
import { IDBFactory } from 'fake-indexeddb';

const tls = 'turns:turn.cloudflare.com:443?transport=tcp';
const credentials = {
  type: 'credentials',
  username: 'temporary',
  credential: 'grant',
  urls: ['turn:turn.cloudflare.com:3478?transport=udp', tls],
  ttl: 7200,
};
const sockets: TestSocket[] = [];
const connections: TestPeer[] = [];
const clients: PairTransport[] = [];
const broker: string[] = [];
let newChallenge: () => string | undefined;

class TestSocket {
  readonly challenge = newChallenge();
  onmessage?: (event: { data: string }) => void;
  onclose?: () => void;
  closed = false;
  other?: TestSocket;
  requested = false;
  constructor(readonly url: URL) {
    sockets.push(this);
    if (url.searchParams.get('role') === 'host') this.emit({ type: 'ready' });
    else {
      const room = url.searchParams.get('room');
      const host = sockets.find(
        (socket) => socket !== this && socket.url.searchParams.get('room') === room && !socket.closed,
      );
      if (!host || host.other) {
        this.emit({ type: 'error', message: host ? 'Room full.' : 'Host unavailable.' });
        return;
      }
      this.other = host;
      host.other = this;
      this.emit({ type: 'paired', turn: true, challenge: this.challenge });
      host.emit({ type: 'paired', turn: true, challenge: host.challenge });
    }
  }
  emit(packet: object) {
    queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(packet) }));
  }
  send(data: string) {
    broker.push(data);
    const packet = JSON.parse(data);
    if (packet.type === 'signal') this.other!.emit(packet);
    else if (packet.type === 'relay') {
      this.requested = true;
      if (this.other!.requested) {
        this.emit(credentials);
        this.other!.emit(credentials);
      }
    }
  }
  close() {
    this.closed = true;
    queueMicrotask(() => this.onclose?.());
  }
}

class Channel extends EventTarget {
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  other?: Channel;
  closed = false;
  send(data: string) {
    queueMicrotask(() => this.other!.onmessage?.({ data }));
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.dispatchEvent(new Event('close'));
  }
}

class TestPeer {
  localDescription?: { sdp: string };
  sctp = { maxMessageSize: 65536 };
  remote?: TestPeer;
  connectionState = 'new';
  iceGatheringState = 'complete';
  iceConnectionState = 'new';
  onconnectionstatechange?: () => void;
  oniceconnectionstatechange?: () => void;
  channel = new Channel();
  closed = false;
  constructor(readonly config: RTCConfiguration) {
    connections.push(this);
  }
  createDataChannel(label: string, options: RTCDataChannelInit) {
    expect(label).toBe('recto-v1');
    expect(options).toMatchObject({ negotiated: true, id: 0, ordered: true });
    return this.channel;
  }
  async setLocalDescription() {
    this.localDescription = {
      sdp:
        'm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 ' +
        connections.indexOf(this) +
        '\r\n',
    };
  }
  async setRemoteDescription({ sdp, type }: RTCSessionDescriptionInit) {
    const peer = connections.find((candidate) => candidate.localDescription?.sdp === sdp)!;
    this.remote = peer;
    this.channel.other = peer.channel;
    if (type === 'answer' && (directWorks || this.config.iceTransportPolicy === 'relay')) {
      this.channel.onopen?.();
      peer.channel.onopen?.();
    }
  }
  async getStats() {
    const candidate =
      this.config.iceTransportPolicy === 'relay'
        ? { candidateType: 'relay', relayProtocol: 'tls' }
        : { candidateType: 'srflx' };
    return new Map<string, object>([
      ['dtls', { type: 'transport', selectedCandidatePairId: 'used' }],
      ['used', { localCandidateId: 'local', remoteCandidateId: 'remote' }],
      ['local', candidate],
      ['remote', candidate],
    ]);
  }
  close() {
    this.closed = true;
  }
}

let directWorks = true;
function client(name: string) {
  const states: PairState[] = [];
  const onChannel = vi.fn<(channel: RTCDataChannel) => void>();
  const transport = new PairTransport({ name, onState: (state) => states.push(state), onChannel });
  clients.push(transport);
  return {
    transport,
    states,
    onChannel,
    get state() {
      return states.at(-1)!;
    },
  };
}

async function until(test: () => boolean) {
  await vi.waitFor(() => expect(test()).toBe(true), { interval: 5, timeout: 2500 });
}

beforeEach(() => {
  newChallenge = () => crypto.randomUUID();
  directWorks = true;
  vi.stubGlobal('window', { location: { href: 'https://recto.test/site/?example#private' } });
  vi.stubGlobal('WebSocket', TestSocket);
  vi.stubGlobal('RTCPeerConnection', TestPeer);
});

afterEach(() => {
  clients.splice(0).forEach((client) => client.close());
  connections.length = 0;
  sockets.length = 0;
  broker.length = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('private invitations', () => {
  it('authenticates room, direction, order, challenge and exact description', async () => {
    const key = ticket();
    const message = { name: 'Ana', sdp: 'sdp with ice candidates' };
    const data = await seal(key, 'host', 0, 'attempt', message);
    expect(data).not.toContain('ice candidates');
    expect(await unseal(key, 'host', 0, 'attempt', data)).toEqual(message);
    await expect(unseal({ ...key, room: ticket().room }, 'host', 0, 'attempt', data)).rejects.toThrow();
    await expect(unseal({ ...key, secret: ticket().secret }, 'host', 0, 'attempt', data)).rejects.toThrow();
    await expect(unseal(key, 'guest', 0, 'attempt', data)).rejects.toThrow();
    await expect(unseal(key, 'host', 1, 'attempt', data)).rejects.toThrow();
    await expect(unseal(key, 'host', 0, 'other', data)).rejects.toThrow();
    await expect(unseal(key, 'host', 0, 'attempt', data.slice(1))).rejects.toThrow();
    expect(await verificationCode(key.room, 'offer', 'answer')).not.toBe(
      await verificationCode(key.room, 'offer', 'modified'),
    );
  });

  it('rejects expired, malformed and incompatible links before touching the network', () => {
    const guest = client('Ben');
    const expired = new URL(invitation(ticket(), Date.now() - 1));
    expect(() => parseInvitation(expired.hash)).toThrow('expired');
    expect(isManualInvite('#random')).toBe(false);
    guest.transport.join(expired.hash);
    expect(guest.state.phase).toBe('failed');
    guest.transport.join('#recto-pair-2.xxx');
    expect(guest.state.phase).toBe('failed');
    expect(sockets).toHaveLength(0);
    expect(connections).toHaveLength(0);
  });

  it('never accepts a provider substitution, plain TURN endpoint or unbounded lifetime', () => {
    expect(parseTurn(credentials).server.urls).toEqual([tls]);
    expect(() => parseTurn({ ...credentials, ttl: Infinity })).toThrow();
    expect(() => parseTurn({ ...credentials, ttl: 7201 })).toThrow();
    expect(() =>
      parseTurn({ ...credentials, urls: ['turns:example.net:443?transport=tcp', 'turn:turn.cloudflare.com:3478'] }),
    ).toThrow();
    expect(() => parseTurn({ ...credentials, credential: '' })).toThrow();
  });
});

async function pair(manual = false) {
  const host = client('Ana'),
    guest = client('Ben');
  host.transport.host(manual);
  await until(() => !!host.state.invite);
  const link = new URL(host.state.invite!);
  expect(link.pathname).toBe('/site/join.html');
  expect(link.search).toBe('');
  expect(isManualInvite(link.hash)).toBe(manual);
  guest.transport.join(link.hash);
  if (manual) await until(() => !!guest.state.answer);
  else await until(() => host.state.phase === 'approve');
  return { host, guest, link };
}

async function verify({ host, guest }: Awaited<ReturnType<typeof pair>>) {
  await until(() => host.state.phase === 'verify' && guest.state.phase === 'verify');
  expect(guest.state.code).toBe(host.state.code);
  expect(guest.state.code).toMatch(/^[\dA-F]{4} [\dA-F]{4} [\dA-F]{4}$/);
  host.transport.verify();
  await Promise.resolve();
  expect(host.state.verified).toBe(true);
  expect(host.onChannel).not.toHaveBeenCalled();
  expect(guest.onChannel).not.toHaveBeenCalled();
  guest.transport.verify();
  await until(() => host.state.phase === 'connected' && guest.state.phase === 'connected');
  expect(host.onChannel).toHaveBeenCalledOnce();
  expect(guest.onChannel).toHaveBeenCalledOnce();
}

describe('two-person pairing', () => {
  it('requires mutual opt-in after code verification and keeps enrollment off the signaling server', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    // The test transport runs both browser tabs in one process. Simulate
    // distinct profile tags, observing the resulting local writes separately.
    const tag = vi.spyOn(devices, 'profileTag');
    const save = vi.spyOn(devices, 'rememberDevice').mockResolvedValue();
    for (const agree of [false, true]) {
      tag.mockResolvedValueOnce('guest-profile').mockResolvedValueOnce('host-profile');
      const { host, guest } = await pair();
      host.transport.approve();
      await until(() => !!host.state.supportsTrust && !!guest.state.supportsTrust);
      host.transport.verify(true);
      await Promise.resolve();
      expect(save).not.toHaveBeenCalled();
      guest.transport.verify(agree);
      await until(() => host.state.phase === 'connected' && guest.state.phase === 'connected');
      expect(save).toHaveBeenCalledTimes(agree ? 2 : 0);
    }
    const secret = save.mock.calls[0]![0];
    expect(secret).toHaveLength(43);
    expect(save).toHaveBeenCalledWith(secret, 'Ana');
    expect(save).toHaveBeenCalledWith(secret, 'Ben');
    expect(broker.join('')).not.toContain(secret);
  });

  it('recognizes a previously verified device but waits for approval and honors revocation while pending', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    await devices.rememberDevice(devices.newDeviceSecret(), 'Original label');
    vi.spyOn(devices, 'profileTag').mockResolvedValueOnce('guest-profile').mockResolvedValueOnce('host-profile');
    const { host, guest } = await pair(true);
    host.transport.answer(guest.state.answer!);
    await until(() => !!host.state.trustedName && !!guest.state.trustedName);
    expect(host.state).toMatchObject({ trustedName: 'Original label', peer: 'Ben' });
    expect(host.state.code).toBeUndefined();
    expect(host.onChannel).not.toHaveBeenCalled();
    await devices.forgetDevice((await devices.listDevices())[0]!.id);
    host.transport.verify();
    await until(() => host.state.phase === 'failed');
    expect(host.onChannel).not.toHaveBeenCalled();
    expect(guest.onChannel).not.toHaveBeenCalled();
  });

  it('never identifies two tabs of the same profile as a stored third party', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    await devices.rememberDevice(devices.newDeviceSecret(), 'Someone else');
    const users = await pair();
    users.host.transport.approve();
    await verify(users);
    expect(users.host.states.some((s) => s.trustedName || s.supportsTrust)).toBe(false);
    expect(await devices.listDevices()).toHaveLength(1);
  });

  it('uses only STUN and no session service for manual invitation and answer', async () => {
    const users = await pair(true);
    users.host.transport.answer(users.guest.state.answer!);
    await verify(users);
    expect(sockets).toHaveLength(0);
    expect(users.host.state.route).toBe('Direct');
    expect(users.guest.state.peer).toBe('Ana');
    expect(users.host.state.peer).toBe('Ben');
    expect(connections[0]?.config).toEqual({ iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] });
    connections[0]!.channel.close();
    expect(users.host.state.phase).toBe('failed');
  });

  it('rejects an invalid pasted answer and does not send the document', async () => {
    const users = await pair(true);
    users.host.transport.answer('other');
    await until(() => users.host.state.phase === 'failed');
    users.host.transport.verify();
    expect(users.host.onChannel).not.toHaveBeenCalled();
    expect(connections[0]!.closed).toBe(true);
  });

  it('requires host approval, hides the invitation and descriptions from signaling, then closes the sockets', async () => {
    const users = await pair();
    const { host, guest, link } = users;
    expect(connections).toHaveLength(0);
    expect(host.state.peer).toBe('Ben');
    const other = client('Ada');
    other.transport.join(link.hash);
    await until(() => other.state.phase === 'failed');
    expect(other.state.error).toContain('full');
    host.transport.approve();
    await verify(users);
    expect(sockets.every((s) => s.closed)).toBe(true);
    const packetLog = JSON.stringify([sockets.map((s) => s.url.href), broker]);
    expect(sockets[0]!.url.href).toMatch(/^wss:\/\/recto\.test\/site\/api\/pair\?room=[\w-]{22}&role=host$/);
    expect(packetLog).not.toContain(parseInvitation(link.hash).key.secret);
    expect(packetLog).not.toMatch(/fingerprint|webrtc-datachannel|type.*relay/);
    expect(guest.state.route).toBe('Direct');
    expect(host.state.invite).toBeUndefined();
    const receive = vi.fn();
    guest.onChannel.mock.calls[0]![0].onmessage = receive;
    host.onChannel.mock.calls[0]![0].send('draft');
    await Promise.resolve();
    expect(receive).toHaveBeenCalledWith({ data: 'draft' });
  });

  it('never requests TURN on a failed authentication or malformed signal', async () => {
    const users = await pair();
    sockets[0]!.emit({ type: 'signal', data: 'invalid' });
    await until(() => users.host.state.phase === 'failed');
    users.host.transport.relay();
    expect(sockets[0]!.requested).toBe(false);
    expect(users.host.state.relayAvailable).toBeFalsy();
  });

  it('refuses to release a channel that cannot carry an 8 KiB frame', async () => {
    const users = await pair(true);
    connections[0]!.sctp.maxMessageSize = 4096;
    users.host.transport.answer(users.guest.state.answer!);
    await until(() => users.host.state.phase === 'failed');
    expect(users.host.state.error).toContain('cannot carry');
    expect(users.host.onChannel).not.toHaveBeenCalled();
  });

  it('lets either peer retry direct pairing on the same socket after a unilateral relay request', async () => {
    directWorks = false;
    const users = await pair();
    users.host.transport.approve();
    await until(() => !!connections[0]?.remote);
    connections[1]!.connectionState = 'failed';
    connections[1]!.onconnectionstatechange!();
    await until(() => !!users.host.state.relayAvailable && !!users.guest.state.relayAvailable);
    directWorks = true;
    users.host.transport.relay();
    users.guest.transport.retry();
    await verify(users);
    expect(sockets).toHaveLength(2);
    expect(sockets.some((s) => s.requested)).toBe(false);
    expect(users.host.states.concat(users.guest.states).some((s) => s.relayChallenge)).toBe(false);
    expect(users.guest.state.route).toBe('Direct');
  });

  it.each([undefined, 'not-a-uuid'])('disables TURN with an invalid server challenge (%s)', async (challenge) => {
    directWorks = false;
    newChallenge = () => challenge;
    const { host, guest } = await pair();
    host.transport.approve();
    await until(() => !!connections[0]?.remote);
    for (const connection of connections) {
      connection.iceConnectionState = 'failed';
      connection.oniceconnectionstatechange!();
    }
    await until(() => host.state.phase === 'failed' && guest.state.phase === 'failed');
    for (const { state, transport } of [host, guest]) {
      expect(state.relayAvailable).toBeFalsy();
      expect(state.error).toContain('unavailable');
      transport.relay();
      expect(transport.submitRelay(crypto.randomUUID(), 'check')).toBe(false);
    }
    expect(sockets.some((s) => s.requested)).toBe(false);
  });

  it('refuses Worker credentials before local verification even when both writers agree', async () => {
    directWorks = false;
    const { host, guest } = await pair();
    host.transport.approve();
    await until(() => !!connections[0]?.remote);
    connections[0]!.iceConnectionState = 'failed';
    connections[0]!.oniceconnectionstatechange!();
    await until(() => !!guest.state.relayAvailable && !!host.state.relayAvailable);
    host.transport.relay();
    guest.transport.relay();
    await until(() => !!host.state.relayChallenge && !!guest.state.relayChallenge);
    const challenge = guest.state.relayChallenge!;
    guest.transport.close();
    expect(guest.transport.submitRelay(challenge, 'late')).toBe(false);
    sockets[0]!.emit(credentials);
    await until(() => host.state.phase === 'failed');
    expect(connections).toHaveLength(2);
    expect(sockets.some((s) => s.requested)).toBe(false);
  });

  it('negotiates TLS-only credentials after both agree and re-verifies the replacement channel', async () => {
    directWorks = false;
    const users = await pair();
    const { host, guest } = users;
    host.transport.approve();
    await until(() => !!connections[0]?.remote);
    connections[0]!.iceConnectionState = 'failed';
    connections[0]!.oniceconnectionstatechange!();
    await until(() => !!guest.state.relayAvailable && !!host.state.relayAvailable);
    expect(connections.every((pc) => pc.closed)).toBe(true);
    host.transport.relay();
    host.transport.relay();
    expect(host.state.relayPending).toBe(true);
    expect(host.state.relayChallenge).toBeUndefined();
    expect(host.transport.submitRelay(sockets[0]!.challenge!, 'early')).toBe(false);
    expect(connections).toHaveLength(2);
    expect(sockets[1]!.requested).toBe(false);
    vi.useFakeTimers();
    guest.transport.relay();
    await until(() => !!host.state.relayChallenge && !!guest.state.relayChallenge);
    const a = host.state.relayChallenge!,
      b = guest.state.relayChallenge!;
    expect(a).toBe(sockets[0]!.challenge);
    expect(b).toBe(sockets[1]!.challenge);
    expect(a).not.toBe(b);
    expect(host.transport.submitRelay(b, 'wrong')).toBe(false);
    for (const invalid of [undefined, 0, {}, '', '  ', 'a'.repeat(2049)])
      expect(host.transport.submitRelay(a, invalid)).toBe(false);
    expect(sockets.some((s) => s.requested)).toBe(false);
    expect(host.transport.submitRelay(a, 'host-token')).toBe(true);
    expect(host.transport.submitRelay(a, 'duplicate')).toBe(false);
    expect(host.state.relayChallenge).toBeUndefined();
    expect(host.state.relaySubmitted).toBe(true);
    expect(guest.transport.submitRelay(b, 'guest-token')).toBe(true);
    await verify(users);
    expect(broker.map((data) => JSON.parse(data)).filter((p) => p.type === 'relay')).toEqual([
      { type: 'relay', token: 'host-token' },
      { type: 'relay', token: 'guest-token' },
    ]);
    expect(JSON.stringify([host.states, guest.states, sockets.map((s) => s.url.href)])).not.toMatch(
      /host-token|guest-token/,
    );
    expect(host.state.route).toBe('Relayed');
    expect(guest.state.route).toBe('Relayed');
    expect(connections.slice(2).map((pc) => pc.config)).toEqual(
      [0, 1].map(() => ({
        iceTransportPolicy: 'relay',
        iceServers: [{ username: 'temporary', credential: 'grant', urls: [tls] }],
      })),
    );
    expect(broker.join('')).not.toContain('temporary');
    await vi.advanceTimersByTimeAsync(6_900_000);
    expect(host.state.relayAvailable).toBe(true);
    expect(guest.state.relayAvailable).toBe(true);
    host.transport.relay();
    connections[3]!.channel.close(); // remote observes the old connection shutting down
    await vi.advanceTimersByTimeAsync(1250);
    await until(() => !!host.state.relayPending && !!guest.state.relayAvailable);
    expect(sockets.slice(2).some((socket) => socket.requested)).toBe(false);
    guest.transport.relay();
    await until(() => !!host.state.relayChallenge && !!guest.state.relayChallenge);
    expect(host.transport.submitRelay(a, 'old-token')).toBe(false);
    expect(guest.transport.submitRelay(b, 'old-token')).toBe(false);
    expect(host.transport.submitRelay(host.state.relayChallenge!, 'new-host-token')).toBe(true);
    expect(guest.transport.submitRelay(guest.state.relayChallenge!, 'new-guest-token')).toBe(true);
    await until(() => host.onChannel.mock.calls.length === 2 && guest.onChannel.mock.calls.length === 2);
    expect(sockets.slice(2).every((socket) => socket.requested)).toBe(true);
    expect(host.state.route).toBe('Relayed');
  });

  it('reconnects under a new room without reusing the invitation after a direct connection drops', async () => {
    const users = await pair();
    users.host.transport.approve();
    await verify(users);
    connections[0]!.channel.close();
    connections[1]!.channel.close();
    expect(users.host.state.phase).toBe('reconnecting');
    expect(users.guest.state.phase).toBe('reconnecting');
    await until(() => users.host.onChannel.mock.calls.length === 2 && users.guest.onChannel.mock.calls.length === 2);
    expect(sockets[2]!.url.searchParams.get('room')).not.toBe(sockets[0]!.url.searchParams.get('room'));
    expect(sockets[2]!.url.searchParams.get('room')).toBe(sockets[3]!.url.searchParams.get('room'));
    expect(sockets.every((s) => s.closed)).toBe(true);
    expect(users.host.state.peer).toBe('Ben');
  });

  it('cancels a pending connection, ignores stale events and allows a fresh invitation on retry', async () => {
    const host = client('Ana');
    host.transport.host();
    await until(() => !!host.state.invite);
    const link = host.state.invite;
    host.transport.retry();
    await until(() => !!host.state.invite);
    expect(host.state.invite).not.toBe(link);
    const count = host.states.length;
    host.transport.close();
    sockets[1]!.emit({ type: 'paired', turn: true });
    await Promise.resolve();
    expect(host.states).toHaveLength(count);
    expect(sockets[1]!.closed).toBe(true);
  });

  it('keeps waiting for a verified writer after the first ten-minute reconnect window', async () => {
    const users = await pair();
    users.host.transport.approve();
    await verify(users);
    vi.useFakeTimers();
    connections[0]!.channel.close();
    await vi.advanceTimersByTimeAsync(500);
    const room = sockets[2]!.url.searchParams.get('room');
    await vi.advanceTimersByTimeAsync(600_001);
    expect(sockets[2]!.closed).toBe(true);
    expect(users.host.state.phase).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sockets[3]!.url.searchParams.get('room')).toBe(room);
    connections[1]!.channel.close();
    await vi.advanceTimersByTimeAsync(1_250);
    await until(() => users.host.onChannel.mock.calls.length === 2 && users.guest.onChannel.mock.calls.length === 2);
    expect(users.host.state.phase).toBe('connected');
    expect(sockets.some((socket) => socket.requested)).toBe(false);
  });

  it('offers retry on a pairing service interruption and replaces an expired invitation in place', async () => {
    vi.useFakeTimers();
    const host = client('Ada');
    host.transport.host();
    sockets[0]!.close();
    await vi.advanceTimersByTimeAsync(1);
    expect(host.state).toMatchObject({ phase: 'failed', retry: 'pair' });
    host.transport.retry();
    await vi.advanceTimersByTimeAsync(1);
    const invite = host.state.invite;
    expect(invite).toBeTruthy();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(host.state).toMatchObject({ phase: 'failed', retry: 'replace' });
    host.transport.retry();
    await vi.advanceTimersByTimeAsync(1);
    expect(host.state.invite).toBeTruthy();
    expect(host.state.invite).not.toBe(invite);
    expect(connections).toHaveLength(0);
  });

  it('expires forgotten invitations and refuses unauthenticated WebRTC frames', async () => {
    vi.useFakeTimers();
    const host = client('Ana');
    host.transport.host();
    await vi.advanceTimersByTimeAsync(600001);
    expect(host.state.error).toContain('expired');
    vi.useRealTimers();
    const users = await pair();
    users.host.transport.approve();
    await until(() => users.host.state.phase === 'verify');
    connections[0]!.channel.onmessage!({ data: '{"confirm":"wrong"}' });
    expect(users.host.state.phase).toBe('failed');
    expect(users.host.onChannel).not.toHaveBeenCalled();
  });
});
