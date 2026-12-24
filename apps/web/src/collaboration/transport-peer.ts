import { ticket, validTicket, verificationCode, type Ticket, type Role } from './crypto.js';

const relayUrls = new Set([
  'turns:turn.cloudflare.com:5349?transport=tcp',
  'turns:turn.cloudflare.com:443?transport=tcp',
]);

export function parseTurn(message: Record<string, unknown>) {
  const { username, credential, ttl, urls } = message;
  if (
    typeof username !== 'string' ||
    !username ||
    typeof credential !== 'string' ||
    !credential ||
    typeof ttl !== 'number' ||
    !Number.isInteger(ttl) ||
    ttl < 60 ||
    ttl > 7200 ||
    !Array.isArray(urls)
  )
    throw new Error('Invalid relay credentials.');
  const allowed = urls.filter((url): url is string => typeof url === 'string' && relayUrls.has(url));
  if (!allowed.length) throw new Error('No secure relay available.');
  return { server: { urls: allowed, username, credential }, expires: Date.now() + ttl * 1000 };
}

export type Route = 'Relayed' | 'Direct';

interface Options {
  room: string;
  role: Role;
  resume: Ticket | undefined;
  turn: RTCIceServer | undefined;
  manual: boolean;
  send(sdp: string): Promise<void>;
  code(code: string): void;
  verified(channel: RTCDataChannel, resume: Ticket): void;
  route(route: Route): void;
  failure(reason: 'network' | 'authentication' | 'incompatible'): void;
}

function checkDescription(sdp: string) {
  // A manuscript session can only negotiate a data channel.
  const media = sdp.match(/^m=.+$/gm);
  if (!media || media.length !== 1 || !media[0]?.startsWith('m=application ') || !/^a=fingerprint:sha-256 /im.test(sdp))
    throw new Error('Invalid document connection.');
}

/** One attempt, including its own SDP transcript and a fresh DTLS certificate. */
export class Peer {
  private readonly pc: RTCPeerConnection;
  private readonly channel: RTCDataChannel;
  private offer = '';
  private code = '';
  private open = false;
  private confirmed = false;
  private peerConfirmed = false;
  private resume: Ticket | undefined;
  private deadline?: ReturnType<typeof setTimeout>;
  private grace?: ReturnType<typeof setTimeout>;
  private stopGathering?: () => void;
  private disposed = false;

  constructor(private readonly options: Options) {
    this.pc = new RTCPeerConnection(
      options.turn
        ? { iceTransportPolicy: 'relay', iceServers: [options.turn] }
        : { iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] },
    );
    try {
      this.channel = this.pc.createDataChannel('recto-v1', { negotiated: true, id: 0, ordered: true });
    } catch (error) {
      this.pc.close();
      throw error;
    }
    this.channel.binaryType = 'arraybuffer';
    this.channel.onopen = () => {
      if (this.disposed) return;
      clearTimeout(this.deadline);
      const max = this.pc.sctp?.maxMessageSize;
      if (max && max < 8192) {
        this.options.failure('incompatible');
        return;
      }
      this.open = true;
      void this.identifyRoute().then(() => this.showCode());
    };
    this.channel.addEventListener('close', this.failure);
    this.channel.addEventListener('error', this.failure);
    this.channel.onmessage = ({ data }) => this.receiveConfirmation(data);
    this.pc.onconnectionstatechange = () => {
      clearTimeout(this.grace);
      if (this.pc.connectionState === 'disconnected') this.grace = setTimeout(this.failure, 5000);
      else if (['closed', 'failed'].includes(this.pc.connectionState)) this.failure();
    };
    this.pc.oniceconnectionstatechange = () => {
      if (this.pc.iceConnectionState === 'failed') this.failure();
      if (this.open) void this.identifyRoute();
    };
  }

  private failure = () => {
    if (!this.disposed) this.options.failure('network');
  };

  get verifying() {
    return this.open;
  }

  private async identifyRoute() {
    try {
      const stats = await this.pc.getStats();
      stats.forEach((entry) => {
        if (entry.type !== 'transport' || !entry.selectedCandidatePairId || this.disposed) return;
        const pair = stats.get(entry.selectedCandidatePairId);
        if (!pair) return;
        const local = stats.get(pair.localCandidateId);
        const remote = stats.get(pair.remoteCandidateId);
        if (!local?.candidateType || !remote?.candidateType) return;
        const relayed = local.candidateType === 'relay' || remote.candidateType === 'relay';
        if (
          this.options.turn
            ? local.candidateType !== 'relay' ||
              remote.candidateType !== 'relay' ||
              (local.relayProtocol && local.relayProtocol !== 'tls')
            : relayed
        ) {
          this.options.failure('authentication');
          return;
        }
        this.options.route(relayed ? 'Relayed' : 'Direct');
      });
    } catch {
      /* Some engines omit transport statistics. Never infer the route from the requested config. */
    }
  }

  private armDeadline() {
    clearTimeout(this.deadline);
    if (!this.open) this.deadline = setTimeout(this.failure, this.options.turn ? 25_000 : 16_000);
  }

  // Send complete, non-trickle SDP for both the manual and one-link flows.
  private async localDescription() {
    await this.pc.setLocalDescription();
    if (this.disposed) return;
    if (this.pc.iceGatheringState !== 'complete') {
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          this.pc.onicegatheringstatechange = null;
          resolve();
        };
        // A blocked STUN server must not prevent trying an available host candidate.
        const timer = setTimeout(finish, this.options.turn ? 12_000 : 6500);
        this.stopGathering = finish;
        this.pc.onicegatheringstatechange = () => {
          if (this.pc.iceGatheringState === 'complete') finish();
        };
      });
    }
    if (this.disposed) return;
    const sdp = this.pc.localDescription?.sdp;
    if (!sdp) throw new Error('Missing local description.');
    checkDescription(sdp);
    return sdp;
  }

  async start(offer?: string) {
    if (this.options.role === 'host') {
      const local = await this.localDescription();
      if (!local || this.disposed) return;
      this.offer = local;
      if (!this.options.manual) this.armDeadline();
      await this.options.send(local);
      return;
    }
    if (!offer) throw new Error('Offer missing.');
    checkDescription(offer);
    await this.pc.setRemoteDescription({ type: 'offer', sdp: offer });
    if (this.disposed) return;
    const answer = await this.localDescription();
    if (!answer || this.disposed) return;
    this.code = await verificationCode(this.options.room, offer, answer);
    if (this.disposed) return;
    if (!this.options.manual) this.armDeadline();
    await this.options.send(answer);
    this.showCode();
  }

  async answer(sdp: string) {
    if (this.options.role !== 'host' || !this.offer || this.code) throw new Error('Unexpected answer.');
    checkDescription(sdp);
    this.code = await verificationCode(this.options.room, this.offer, sdp);
    if (this.disposed) return;
    await this.pc.setRemoteDescription({ type: 'answer', sdp });
    if (!this.disposed) this.armDeadline();
  }

  private showCode() {
    if (this.disposed || !this.code || !this.open || this.confirmed) return;
    if (this.options.resume) this.verify();
    else this.options.code(this.code);
  }

  /** Ordered confirmation frames precede all document frames on this channel. */
  verify() {
    if (!this.open || !this.code || this.disposed || this.confirmed) return;
    this.confirmed = true;
    if (this.options.role === 'host') this.resume = this.options.resume ?? ticket();
    try {
      this.channel.send(JSON.stringify({ confirm: this.code, ...(this.options.role === 'host' && this.resume) }));
    } catch {
      this.failure();
      return;
    }
    this.finish();
  }

  private receiveConfirmation(data: unknown) {
    try {
      if (this.peerConfirmed || !this.code || typeof data !== 'string' || data.length > 512) throw new Error();
      const confirmation = JSON.parse(data);
      if (confirmation?.confirm !== this.code) throw new Error();
      if (this.options.role === 'guest') {
        const { room, secret } = confirmation;
        if (!validTicket(room, secret)) throw new Error();
        this.resume = { room, secret };
      }
      this.peerConfirmed = true;
    } catch {
      this.options.failure('authentication');
      return;
    }
    this.finish();
  }

  private finish() {
    if (!this.disposed && this.confirmed && this.peerConfirmed && this.resume) {
      this.channel.onmessage = null;
      this.options.verified(this.channel, this.resume);
    }
  }

  close() {
    this.disposed = true;
    clearTimeout(this.deadline);
    clearTimeout(this.grace);
    this.stopGathering?.();
    this.channel.close();
    this.pc.close();
  }
}
