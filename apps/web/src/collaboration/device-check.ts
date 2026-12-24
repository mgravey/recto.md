import type { Role } from './crypto.js';
import { paddedDeviceProofs, matchDevice, profileTag } from './trusted-devices.js';

export interface RecognizedDevice {
  id: string;
  name: string;
}

// These frames travel on the new DTLS channel, before confirmation. The guest
// probes with fresh proofs. The host answers only for the matching pair. Both
// sides must recognize the other or both fall back to comparing codes.
export class DeviceCheck {
  private step: 'proofs' | 'reply' | 'result' | 'busy' | 'done';
  private device: RecognizedDevice | undefined;
  private eligible = false;

  constructor(
    private readonly context: string,
    role: Role,
    private readonly send: (frame: object) => void,
    private readonly ready: (eligible: boolean, device?: RecognizedDevice) => void,
  ) {
    this.step = role === 'guest' ? 'busy' : 'proofs';
  }

  async start() {
    if (this.step !== 'busy') return;
    const [proofs, tag] = await Promise.all([
      paddedDeviceProofs(this.context, 'guest'),
      profileTag(this.context).catch(() => null),
    ]);
    this.eligible = Boolean(tag);
    this.step = 'reply';
    this.send({ proofs, tag });
  }

  async receive(frame: Record<string, unknown>) {
    const step = this.step;
    this.step = 'busy';
    if (step === 'proofs' && Array.isArray(frame.proofs)) {
      const tag = await profileTag(this.context).catch(() => null);
      this.eligible = Boolean(tag && typeof frame.tag === 'string' && frame.tag !== tag);
      const match = this.eligible && (await matchDevice(this.context, 'guest', frame.proofs).catch(() => undefined));
      if (match) this.device = { id: match.id, name: match.name };
      this.step = 'result';
      this.send({ reply: match ? match.reply : null, eligible: this.eligible });
    } else if (step === 'reply' && (frame.reply === null || typeof frame.reply === 'string')) {
      this.eligible = this.eligible && frame.eligible === true;
      const match =
        this.eligible && frame.reply && (await matchDevice(this.context, 'host', [frame.reply]).catch(() => undefined));
      this.step = 'done';
      this.send({ recognized: Boolean(match) });
      this.ready(this.eligible, match ? { id: match.id, name: match.name } : undefined);
    } else if (step === 'result' && typeof frame.recognized === 'boolean' && (!frame.recognized || this.device)) {
      this.step = 'done';
      this.ready(this.eligible, frame.recognized ? this.device : undefined);
    } else throw new Error('Unexpected device check.');
  }
}
