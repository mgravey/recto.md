/** Only this random routing ID is sent to the pairing service. */
export interface Ticket {
  room: string;
  secret: string;
}

export type Role = 'host' | 'guest';
const protocol = 'recto-pair-1';
const encoder = new TextEncoder();
const maxSignal = 64 * 1024;

export function encode(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function decode(value: string) {
  if (!/^[\w-]+$/.test(value) || value.length > maxSignal) throw new Error('Invalid pairing message.');
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
}

export function randomId() {
  return encode(crypto.getRandomValues(new Uint8Array(16)));
}

export function ticket(): Ticket {
  return { room: randomId(), secret: encode(crypto.getRandomValues(new Uint8Array(32))) };
}

export function validTicket(room: unknown, secret: unknown): room is string {
  return (
    typeof room === 'string' && typeof secret === 'string' && /^[\w-]{22}$/.test(room) && /^[\w-]{43}$/.test(secret)
  );
}

export function invitation({ room, secret }: Ticket, expires: number, manualOffer?: string): string {
  const url = new URL('join.html', window.location.href);
  url.hash = [protocol, room, secret, expires, ...(manualOffer ? [manualOffer] : [])].join('.');
  return url.href;
}

export function parseInvitation(fragment: string) {
  const [version, room, secret, timestamp, manualOffer, extra] = fragment.replace(/^#/, '').split('.');
  if (
    version !== protocol ||
    !secret ||
    !validTicket(room, secret) ||
    !timestamp ||
    !/^\d{13}$/.test(timestamp) ||
    extra !== undefined ||
    manualOffer === '' ||
    (manualOffer && manualOffer.length > maxSignal)
  )
    throw new Error('Invalid or incompatible invitation. Ask for a new link.');
  const expires = Number(timestamp);
  if (expires <= Date.now()) throw new Error('This invitation expired. Ask for a new link.');
  return { key: { room, secret }, expires, manualOffer };
}

/** A unique 96-bit IV per message. The ordered socket carries no key, name, or plaintext SDP. */
export async function seal(key: Ticket, sender: Role, sequence: number, scope: string, value: unknown) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const additionalData = encoder.encode(JSON.stringify([protocol, key.room, sender, sequence, scope]));
  const aes = await crypto.subtle.importKey('raw', decode(key.secret), 'AES-GCM', false, ['encrypt']);
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData },
    aes,
    encoder.encode(JSON.stringify(value)),
  );
  const bytes = new Uint8Array(iv.length + ciphertext.byteLength);
  bytes.set(iv);
  bytes.set(new Uint8Array(ciphertext), iv.length);
  const result = encode(bytes);
  if (result.length > maxSignal) throw new Error('The connection details are too large.');
  return result;
}

export async function unseal(
  key: Ticket,
  sender: Role,
  sequence: number,
  scope: string,
  encoded: string,
): Promise<Record<string, unknown>> {
  const bytes = decode(encoded);
  const additionalData = encoder.encode(JSON.stringify([protocol, key.room, sender, sequence, scope]));
  const aes = await crypto.subtle.importKey('raw', decode(key.secret), 'AES-GCM', false, ['decrypt']);
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData },
    aes,
    bytes.subarray(12),
  );
  const value: unknown = JSON.parse(new TextDecoder().decode(plaintext));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid pairing data.');
  return value as Record<string, unknown>;
}

/** Both browsers compare the same exact authenticated SDP transcript, including both DTLS fingerprints. */
export async function verificationCode(room: string, offer: string, answer: string) {
  const bytes = encoder.encode(JSON.stringify([protocol, room, offer, answer]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const digits = Array.from(digest.subarray(0, 6), (x) => x.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return [digits.slice(0, 4), digits.slice(4, 8), digits.slice(8)].join(' ');
}
