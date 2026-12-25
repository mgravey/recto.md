import { RELAY_APPROVAL_BYTES, type ImageOffer } from './draft-images.js';
import { MAX_WRITERS, SharedDraft, writerName } from './draft.js';
import { PairTransport, type PairState } from './transport.js';

export interface WriterLink {
  readonly slot: number;
  readonly serial: number;
  readonly transport: PairTransport;
  readonly pair: PairState;
  readonly joined: boolean;
  readonly imageOffer?: ImageOffer | undefined;
  readonly name: string;
}

interface RoomSnapshot {
  links: readonly WriterLink[];
  active: boolean;
  notice: string;
}

/** One host-owned draft, one independent invitation and reconnect ticket per guest.
 * Guests have only a link to the host. A pending invitation reserves its slot. */
export class WritingRoom {
  readonly draft: SharedDraft;
  private readonly hosting: boolean;
  private readonly alias: string;
  private readonly subscribers = new Set<() => void>();
  private snapshot: RoomSnapshot = { links: [], active: false, notice: '' };
  private serial = 0;
  private closed = false;

  constructor(
    options: ConstructorParameters<typeof SharedDraft>[0],
    private readonly onPaired?: () => void,
  ) {
    this.hosting = Boolean(options.host);
    this.alias = options.alias;
    this.draft = new SharedDraft({
      ...options,
      onDeparture: (slot, error, name) => {
        const link = this.snapshot.links.find((l) => l.slot === slot);
        if (link) {
          this.release(link, (name ?? link.name) + (error ? ' · ' + error : ' left.'));
          link.transport.close();
        }
      },
    });
  }

  getSnapshot = () => this.snapshot;
  subscribe = (callback: () => void) => {
    this.subscribers.add(callback);
    return () => {
      this.subscribers.delete(callback);
    };
  };

  private patch(change: Partial<RoomSnapshot>) {
    this.snapshot = { ...this.snapshot, ...change };
    for (const subscriber of this.subscribers) subscriber();
  }

  dismiss() {
    this.patch({ notice: '' });
  }

  hasOfflineGuest = () => this.hosting && this.snapshot.links.some((l) => l.joined && l.pair.phase !== 'connected');

  invite(manual: boolean) {
    if (!this.hosting || this.closed || this.draft.getSnapshot().paused) return;
    for (let slot = 1; slot < MAX_WRITERS; slot++) {
      if (!this.snapshot.links.some((l) => l.slot === slot)) {
        this.add(slot).host(manual);
        return;
      }
    }
  }

  join(fragment: string) {
    if (!this.hosting && !this.closed && !this.snapshot.links.length) this.add(0).join(fragment);
  }

  private add(slot: number) {
    const serial = ++this.serial;
    // A replacement may reuse a color and slot. Late callbacks from its predecessor
    // must not disconnect it or attach a stale channel to the draft.
    const current = () => this.snapshot.links.find((link) => link.serial === serial);
    const update = (change: Partial<WriterLink>) =>
      this.patch({
        links: this.snapshot.links.map((link) => (link.serial === serial ? { ...link, ...change } : link)),
      });
    const transport = new PairTransport({
      name: this.alias,
      onNotice: (notice) => {
        if (current()) this.patch({ notice });
      },
      onState: (pair) => {
        const link = current();
        if (!link) return;
        const writer = this.draft.getSnapshot().writers.find((w) => w.id === slot);
        if (pair.phase === 'reconnecting' || pair.phase === 'failed') this.draft.disconnect(slot);
        let imageOffer = pair.phase === 'connected' ? link.imageOffer : undefined;
        if (imageOffer?.send && pair.route === 'Direct') {
          imageOffer.send();
          imageOffer = undefined;
        }
        update({
          pair,
          imageOffer,
          name: writer?.name ?? (!link.joined && pair.peer ? writerName(pair.peer) : link.name),
        });
      },
      onChannel: (channel) => {
        if (!current() || this.draft.getSnapshot().finished) {
          channel.close();
          return;
        }
        this.draft.connect(channel, slot, (offer) => {
          const link = current();
          if (!link || link.pair.phase !== 'connected') return;
          const large = Math.max(offer.bytes, offer.largestSource) > RELAY_APPROVAL_BYTES;
          if (offer.send && (link.pair.route === 'Direct' || !large)) offer.send();
          else update({ imageOffer: offer });
        });
        update({ joined: true });
        if (!this.snapshot.active) {
          this.patch({ active: true });
          this.onPaired?.();
        }
      },
    });
    const link: WriterLink = {
      slot,
      serial,
      transport,
      joined: false,
      name: slot ? 'Guest ' + slot : 'Host',
      pair: { phase: 'connecting', manual: false },
    };
    this.patch({ links: [...this.snapshot.links, link], notice: '' });
    return transport;
  }

  decideImages(link: WriterLink, approve: boolean) {
    if (!link.imageOffer || !this.snapshot.links.includes(link)) return;
    if (approve) link.imageOffer.send?.();
    this.patch({
      links: this.snapshot.links.map((item) => (item === link ? { ...item, imageOffer: undefined } : item)),
    });
  }

  remove(link: WriterLink) {
    if (!this.hosting || !this.snapshot.links.some((l) => l.serial === link.serial)) return;
    this.release(link, '');
    this.draft.remove(link.slot);
    link.transport.close();
  }

  private release(link: WriterLink, notice: string) {
    this.patch({ links: this.snapshot.links.filter((l) => l.serial !== link.serial), notice });
  }

  closeLinks() {
    if (this.closed) return;
    this.closed = true;
    const { links } = this.snapshot;
    this.patch({ links: [] });
    for (const link of links) link.transport.close();
  }

  dispose() {
    this.subscribers.clear();
    this.closeLinks();
    this.draft.dispose();
  }
}
