import { invitation, parseInvitation, randomId, seal, ticket, unseal, type Role, type Ticket } from './crypto.js';
import { parseTurn, Peer, type Route } from './transport-peer.js';
import { rememberDevice } from './trusted-devices.js';

export interface PairState {
  phase: 'connecting' | 'waiting' | 'approve' | 'manual' | 'verify' | 'connected' | 'failed' | 'reconnecting' | 'ended';
  manual: boolean;
  invite?: string;
  answer?: string;
  peer?: string;
  code?: string;
  verified?: boolean;
  supportsTrust?: boolean;
  trustedName?: string;
  error?: string;
  retry?: 'pair' | 'replace';
  relayAvailable?: boolean;
  relayPending?: boolean;
  relayChallenge?: string;
  relaySubmitted?: boolean;
  route?: Route;
}

interface Options {
  name: string;
  onState(state: PairState): void;
  onChannel(channel: RTCDataChannel): void;
  onNotice?(message: string): void;
}

export function isManualInvite(fragment: string) {
  try {
    return Boolean(parseInvitation(fragment).manualOffer);
  } catch {
    return false;
  }
}

const tenMinutes = 600_000;
const authenticationError = 'Could not verify the connection. Stop and use a new invitation.';
const pairingError = 'Pairing service unavailable. Retry or use manual pairing.';

/** The draft outlives this transport. Each replacement gets a fresh handshake. */
export class PairTransport {
  private role: Role = 'host';
  private fragment = '';
  private manual = false;
  private active?: Attempt;
  private closed = false;
  private resume: Ticket | undefined;
  private backoff = 0;
  private wake?: ReturnType<typeof setTimeout>;

  constructor(private readonly options: Options) {}

  host(manual = false) {
    this.role = 'host';
    this.manual = manual;
    this.resume = undefined;
    this.start();
  }

  join(fragment: string) {
    this.role = 'guest';
    this.fragment = fragment;
    this.manual = isManualInvite(fragment);
    this.resume = undefined;
    this.start();
  }

  private start(renew = false) {
    if (this.closed) return;
    clearTimeout(this.wake);
    this.active?.dispose();
    if (typeof RTCPeerConnection !== 'function' || !globalThis.crypto?.subtle) {
      this.options.onState({
        phase: 'failed',
        manual: this.manual,
        error: 'Use a browser with WebRTC on HTTPS or localhost.',
      });
      return;
    }
    let initial;
    try {
      if (!this.resume && this.role === 'guest') initial = parseInvitation(this.fragment);
    } catch {
      this.options.onState({
        phase: 'failed',
        manual: this.manual,
        error: 'Invalid or expired invitation. Ask for a new link.',
      });
      return;
    }
    const resume = this.resume;
    this.active = new Attempt({
      ...this.options,
      name: this.options.name.trim().slice(0, 64) || (this.role === 'host' ? 'Host' : 'Guest'),
      role: this.role,
      manual: this.manual,
      key: resume ?? initial?.key ?? ticket(),
      resume,
      renew,
      expires: initial?.expires ?? Date.now() + tenMinutes,
      manualOffer: initial?.manualOffer,
      connected: (channel, next) => {
        if (!this.manual) this.resume = next;
        this.fragment = '';
        this.backoff = 0;
        this.options.onChannel(channel);
      },
      reconnect: (extend) => {
        if (this.closed) return;
        this.active?.dispose();
        this.options.onState({ phase: 'reconnecting', manual: false });
        const delay = Math.min(30_000, 500 * 2 ** this.backoff++) + (this.role === 'guest' ? 750 : 0);
        this.wake = setTimeout(() => this.start(extend), delay);
      },
    });
    this.active.start();
  }

  approve() {
    this.active?.approve();
  }
  answer(text: string) {
    this.active?.answer(text);
  }
  verify(remember = false) {
    this.active?.verify(remember);
  }
  relay() {
    this.active?.relay();
  }
  submitRelay(challenge: string, token: unknown) {
    return this.active?.submitRelay(challenge, token) ?? false;
  }
  retry() {
    if (!this.active?.retryDirect()) this.start();
  }
  close() {
    this.closed = true;
    clearTimeout(this.wake);
    this.active?.dispose();
    this.resume = undefined;
    this.fragment = '';
    delete this.active;
  }
}

interface AttemptOptions extends Options {
  role: Role;
  manual: boolean;
  key: Ticket;
  expires: number;
  manualOffer: string | undefined;
  resume: Ticket | undefined;
  renew: boolean;
  connected(channel: RTCDataChannel, next: Ticket): void;
  reconnect(renew: boolean): void;
}

/** All asynchronous callbacks belong to one attempt. A stale completion cannot send data to another room. */
class Attempt {
  private socket: WebSocket | undefined;
  private peer: Peer | undefined;
  private remoteName = '';
  private view: PairState;
  private disposed = false;
  private paired = false;
  private relayChallenge?: string;
  private relaySubmitted = false;
  private consent = false;
  private peerConsent = false;
  private generation = 0;
  private grant?: ReturnType<typeof parseTurn>;
  private remoteGrant = false;
  private directFailed = false;
  private challenge = '';
  private scope = '';
  private incoming = 0;
  private outgoing = 0;
  private sends = Promise.resolve();
  private reads = Promise.resolve();
  private expiry?: ReturnType<typeof setTimeout>;
  private renewal?: ReturnType<typeof setTimeout>;
  private opening?: ReturnType<typeof setTimeout>;
  private currentRoute: Route | undefined;

  constructor(private readonly o: AttemptOptions) {
    this.view = { phase: o.resume ? 'reconnecting' : 'connecting', manual: o.manual };
  }

  private show(phase: PairState['phase'], details: Partial<PairState> = {}) {
    if (this.disposed) return;
    this.view = { phase, manual: this.o.manual, ...(this.remoteName && { peer: this.remoteName }), ...details };
    this.o.onState(this.view);
  }

  start() {
    this.show(this.view.phase);
    this.expiry = setTimeout(
      () => {
        // The service also closes an idle room after ten minutes. Either timer
        // can win. A paired signal alone doesn't prove the other tab responded.
        // Retry until both sides have exchanged their authenticated handshake.
        if (this.o.resume && !this.scope) this.unavailable();
        else if (this.o.resume) this.stop('Reconnection timed out. Retry direct to reconnect.');
        else if (this.o.role === 'host') this.stop('Invitation expired.', 'replace');
        else this.stop('Invitation expired. Ask the host for a new link.');
      },
      Math.min(tenMinutes, this.o.expires - Date.now()),
    );
    if (this.o.manual) {
      this.scope = 'manual.' + this.o.expires;
      if (this.o.role === 'host') this.connectPeer();
      else void this.receive(this.o.manualOffer!).catch(() => this.stop(authenticationError));
      return;
    }
    try {
      const url = new URL('api/pair', window.location.href);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      url.search = new URLSearchParams({ room: this.o.key.room, role: this.o.role }).toString();
      const socket = (this.socket = new WebSocket(url));
      this.opening = setTimeout(() => this.unavailable(), 15_000);
      socket.onmessage = ({ data }) => {
        clearTimeout(this.opening);
        this.reads = this.reads.then(() => this.packet(data)).catch(() => this.stop(authenticationError));
      };
      socket.onclose = () => {
        // The other side can close signaling after verification before its final DTLS frame arrives.
        if (this.socket === socket && !this.peer?.verifying && this.view.phase !== 'connected') this.unavailable();
      };
    } catch {
      this.unavailable();
    }
  }

  private unavailable() {
    if (this.disposed) return;
    if (this.o.resume && !this.consent) this.o.reconnect(this.o.renew);
    else this.stop(pairingError, 'pair');
  }

  private async packet(raw: unknown) {
    if (this.disposed || !this.socket) return;
    if (typeof raw !== 'string' || raw.length > 69632) throw new Error();
    const frame = JSON.parse(raw);
    switch (frame?.type) {
      case 'ready':
        if (this.o.role !== 'host' || this.paired) throw new Error();
        if (!this.o.resume) this.show('waiting', { invite: invitation(this.o.key, this.o.expires) });
        return;
      case 'paired':
        if (this.paired) throw new Error();
        this.paired = true;
        if (
          frame.turn === true &&
          typeof frame.challenge === 'string' &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(frame.challenge)
        )
          this.relayChallenge = frame.challenge;
        if (this.o.role === 'host') {
          this.challenge = randomId();
          await this.send({ type: 'hello', nonce: this.challenge, renew: this.o.renew });
        }
        return;
      case 'signal':
        if (!this.paired || typeof frame.data !== 'string') throw new Error();
        await this.receive(frame.data);
        return;
      case 'credentials':
        if (!this.relaySubmitted || this.grant) throw new Error();
        this.grant = parseTurn(frame);
        await this.send({ type: 'granted' });
        if (!this.disposed && this.remoteGrant && this.o.role === 'host') this.connectPeer();
        return;
      case 'error':
        if (this.o.resume && !this.scope) this.unavailable();
        else
          this.stop(
            typeof frame.message === 'string' ? frame.message.slice(0, 160) : pairingError,
            !this.paired && this.o.role === 'host' ? 'replace' : undefined,
          );
        return;
      default:
        throw new Error();
    }
  }

  private send(value: object) {
    const scope = this.scope;
    const generation = this.generation;
    this.sends = this.sends.then(async () => {
      if (this.disposed) return;
      const data = await seal(this.o.key, this.o.role, this.outgoing++, scope, { ...value, generation });
      if (this.disposed) return;
      if (this.o.manual) {
        this.show(
          'manual',
          this.o.role === 'host' ? { invite: invitation(this.o.key, this.o.expires, data) } : { answer: data },
        );
      } else this.socket?.send(JSON.stringify({ type: 'signal', data }));
    });
    return this.sends;
  }

  private async receive(data: string) {
    const host = this.o.role === 'host';
    const msg = await unseal(this.o.key, host ? 'guest' : 'host', this.incoming++, this.scope, data);
    if (this.disposed) return;
    if (typeof msg.generation !== 'number' || !Number.isSafeInteger(msg.generation) || msg.generation > this.generation)
      throw new Error();
    if (msg.generation < this.generation) return; // Crossed retry/consent messages from the prior ICE attempt.
    // Both sides contribute a fresh nonce, including on each reconnect with the same ticket.
    if (!this.scope) {
      if (typeof msg.nonce !== 'string' || !/^[\w-]{22}$/.test(msg.nonce)) throw new Error();
      if (!host && msg.type === 'hello') {
        const nonce = randomId();
        await this.send({ type: 'join', challenge: msg.nonce, nonce, name: this.o.name, renew: this.o.renew });
        this.scope = msg.nonce + '.' + nonce;
      } else if (host && msg.type === 'join' && msg.challenge === this.challenge) {
        this.scope = this.challenge + '.' + msg.nonce;
        this.setName(msg.name);
      } else throw new Error();
      if (this.disposed) return;
      if (this.o.resume && (this.o.renew || msg.renew === true)) {
        this.fallback('Renew encrypted relay access to continue.');
        if (this.o.renew) this.relay();
      } else if (host) {
        if (this.o.resume) this.connectPeer();
        else this.show('approve');
      }
      return;
    }
    if (!this.o.manual && msg.type === 'fallback') {
      if (this.view.phase === 'approve') throw new Error();
      if (!this.directFailed) this.fallback();
      return;
    }
    if (this.directFailed && !this.grant) {
      if (msg.type === 'retry' && !this.bothConsented()) {
        this.restartDirect();
        return;
      }
      if (msg.type === 'consent' && !this.peerConsent) {
        this.peerConsent = true;
        this.checkRelay();
        return;
      }
    }
    if (!this.o.manual && msg.type === 'granted' && this.relaySubmitted && !this.remoteGrant) {
      this.remoteGrant = true;
      if (this.grant && host) this.connectPeer();
      return;
    }
    if (typeof msg.sdp !== 'string' || typeof msg.relay !== 'boolean') throw new Error();
    if (this.directFailed && !msg.relay) return; // A late direct answer cannot replace an approved relay.
    if (msg.relay !== Boolean(this.grant) || (msg.relay && !this.remoteGrant)) throw new Error();
    this.setName(msg.name);
    if (host && msg.type === 'answer' && this.peer) await this.peer.answer(msg.sdp, msg.devices === 1);
    else if (!host && msg.type === 'offer' && !this.peer) this.connectPeer(msg.sdp, msg.devices === 1);
    else throw new Error();
  }

  private setName(name: unknown) {
    if (typeof name !== 'string' || !name.trim() || name.length > 64 || (this.remoteName && this.remoteName !== name))
      throw new Error();
    this.remoteName = name;
  }

  approve() {
    if (!this.disposed && this.view.phase === 'approve') this.connectPeer();
  }

  answer(text: string) {
    if (this.disposed || this.view.phase !== 'manual' || this.o.role !== 'host') return;
    this.show('connecting');
    void this.receive(text.trim()).catch(() => this.stop(authenticationError));
  }

  private connectPeer(offer?: string, supportsTrust = false) {
    if (this.disposed) return;
    this.show(this.o.resume ? 'reconnecting' : 'connecting');
    this.currentRoute = undefined;
    try {
      const peer: Peer = new Peer({
        room: this.o.key.room,
        role: this.o.role,
        resume: this.o.resume,
        manual: this.o.manual,
        turn: this.grant?.server,
        send: (sdp) =>
          this.send({
            type: this.o.role === 'host' ? 'offer' : 'answer',
            sdp,
            name: this.o.name,
            relay: Boolean(this.grant),
            devices: 1,
          }),
        code: (code, supportsTrust, trustedName) =>
          this.show('verify', trustedName ? { trustedName } : { code, supportsTrust }),
        route: (route) => {
          this.currentRoute = route;
          if (this.view.phase === 'connected') this.show('connected', { ...this.view, route });
        },
        verified: (channel, resume, enrollment) => {
          clearTimeout(this.expiry);
          this.disconnectSocket();
          this.o.key = resume;
          this.show('connected', this.currentRoute ? { route: this.currentRoute } : {});
          if (this.grant) {
            this.renewal = setTimeout(
              () => {
                this.show('connected', { ...this.view, relayAvailable: true });
              },
              Math.max(0, this.grant.expires - Date.now() - 300_000),
            );
          }
          this.o.connected(channel, resume);
          if (enrollment === false) {
            this.o.onNotice?.('Device not remembered. Both writers need to select Trust this device.');
          } else if (enrollment) {
            void rememberDevice(enrollment, this.remoteName).catch(() => {
              if (!this.disposed)
                this.o.onNotice?.('Could not remember this device. Check browser storage or forget an old device.');
            });
          }
        },
        failure: (kind) => {
          if (this.peer !== peer) return;
          if (kind === 'authentication') this.stop(authenticationError);
          else if (kind === 'incompatible') this.stop('The connection cannot carry shared draft messages.');
          else if (this.o.manual) this.stop('Manual connection lost. Keep your local copy and use a new invitation.');
          else if (this.view.phase === 'connected') this.o.reconnect(false);
          else if (!this.grant && this.socket && this.view.phase !== 'verify') {
            void this.send({ type: 'fallback' }).catch(() => this.stop(pairingError, 'pair'));
            this.fallback();
          } else this.stop('Connection lost. Retry to synchronize your drafts.');
        },
      });
      this.peer = peer;
      void peer.start(offer, supportsTrust).catch(() => {
        if (this.peer === peer) this.stop('Could not establish a secure WebRTC connection.');
      });
    } catch {
      this.stop('WebRTC is unavailable. Check your browser settings.');
    }
  }

  private fallback(message = 'The direct connection failed.') {
    this.peer?.close();
    this.peer = undefined;
    this.directFailed = true;
    if (!this.relayChallenge) this.stop(message + ' Relay access is unavailable.');
    else this.show('failed', { error: message, relayAvailable: true });
  }

  retryDirect() {
    if (this.disposed || !this.view.relayAvailable || !this.directFailed || this.grant) return false;
    void this.send({ type: 'retry' }).catch(() => this.stop(pairingError, 'pair'));
    this.restartDirect();
    return true;
  }

  private restartDirect() {
    this.generation++;
    this.directFailed = this.consent = this.peerConsent = false;
    if (this.o.role === 'host') this.connectPeer();
    else this.show('connecting');
  }

  private bothConsented() {
    return this.consent && this.peerConsent;
  }

  private checkRelay() {
    if (this.bothConsented() && this.relayChallenge) this.show('connecting', { relayChallenge: this.relayChallenge });
  }

  submitRelay(challenge: string, token: unknown) {
    if (
      this.disposed ||
      !this.socket ||
      !this.bothConsented() ||
      this.relaySubmitted ||
      challenge !== this.view.relayChallenge ||
      typeof token !== 'string' ||
      token.length > 2048 ||
      !token.trim()
    )
      return false;
    this.relaySubmitted = true;
    try {
      // The verification result is for this socket alone. Never forward it over peer signaling.
      this.socket.send(JSON.stringify({ type: 'relay', token }));
      this.show('connecting', { relaySubmitted: true });
      return true;
    } catch {
      this.stop(pairingError, 'pair');
      return false;
    }
  }

  relay() {
    if (this.disposed || !this.view.relayAvailable) return;
    if (this.view.phase === 'connected') {
      this.o.reconnect(true);
      return;
    }
    if (this.consent || !this.relayChallenge || !this.socket) return;
    this.consent = true;
    this.show('connecting', { relayPending: true });
    void this.send({ type: 'consent' }).catch(() => this.stop(pairingError, 'pair'));
    this.checkRelay();
  }

  verify(remember: boolean) {
    if (this.disposed || this.view.phase !== 'verify' || this.view.verified) return;
    this.show('verify', { ...this.view, verified: true });
    this.peer?.verify(remember);
  }

  private stop(message: string, retry?: PairState['retry']) {
    if (!this.disposed) this.show('failed', { error: message, ...(retry && { retry }) });
    this.dispose();
  }

  private disconnectSocket() {
    const current = this.socket;
    this.socket = undefined;
    current?.close();
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.opening);
    clearTimeout(this.expiry);
    clearTimeout(this.renewal);
    this.disconnectSocket();
    this.peer?.close();
    this.peer = undefined;
  }
}
