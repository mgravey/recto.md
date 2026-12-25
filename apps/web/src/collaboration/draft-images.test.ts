import { afterEach, expect, it, vi } from 'vitest';
import { MemoryWorkspace } from '@recto/workspace';
import { IDBFactory } from 'fake-indexeddb';
import { DraftChannel, IMAGE } from './draft-channel.js';
import { DraftImages, prepareSharedImages, sharedImageReferences } from './draft-images.js';
import { SharedDraft } from './draft.js';
import { sharedExportImages } from './shared-image-resources.js';
import * as pdf from '../pdf-preview.js';

const path = 'private/chapters/doc.qmd';
const source = '![Demo](../figures/a.png) ![Again](../figures/a.png) ![Alias](../figures/./a.png)';
const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1);
const webp = Uint8Array.of(
  82,
  73,
  70,
  70,
  0,
  0,
  0,
  0,
  87,
  69,
  66,
  80,
  86,
  80,
  56,
  32,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  1,
  0,
  1,
  0,
);
const bytes = new Uint8Array(30000);
bytes.set(png);
const previews = [
  { reference: '../figures/a.png', bytes },
  { reference: '../figures/./a.png', bytes },
];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('offers only real local images inside the workspace, including nested and encoded references', () => {
  const cases = [
    '---\ntitle: "![](data.png)"\n---',
    source,
    '![](<my report.pdf> "title") ![](../images/a%20b.svg)',
    '![](https://remote/image.png) ![](//remote/image.png) ![](data:image/xxx)',
    '![](../../../x.png) ![](../../.git/private.png) ![](../../%2erecto/comments/a.png) ![](a.yaml)',
    '<!-- ![](hidden.png) -->',
    '`![](code.png)`',
    '```\n![](example.png)\n```',
  ];
  expect(sharedImageReferences(path, cases.join('\n\n'))).toEqual([
    { reference: '../figures/a.png', path: 'private/figures/a.png' },
    { reference: '../figures/./a.png', path: 'private/figures/a.png' },
    { reference: 'my report.pdf', path: 'private/chapters/my report.pdf' },
    { reference: '../images/a%20b.svg', path: 'private/images/a b.svg' },
  ]);
  const many = Array.from({ length: 100 }, (_, i) => '![](' + i + '.png)').join(' ');
  expect(sharedImageReferences(path, many)).toHaveLength(100);
});

function canvasMock() {
  const drawImage = vi.fn();
  const toBlob = vi.fn((done: (value: Blob) => void) => done(new Blob([webp])));
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({ drawImage }), toBlob }) });
  vi.stubGlobal(
    'Image',
    class {
      naturalWidth = 8000;
      naturalHeight = 4000;
      decode() {
        return Promise.resolve();
      }
    },
  );
  const revoke = vi.spyOn(URL, 'revokeObjectURL');
  return { drawImage, revoke, toBlob };
}

it('exports PNG copies of referenced previews without exposing blob URLs or rereading the project', async () => {
  const { toBlob, revoke } = canvasMock();
  const file = new Blob([webp], { type: 'image/webp' });
  const images = [
    { path: '../private/a.jpg', content: file, objectUrl: 'blob:private' },
    { path: 'my figure.pdf', content: file, objectUrl: 'blob:private' },
    { path: 'unused.png', content: file, objectUrl: 'blob:private' },
  ];
  const controller = new AbortController();
  const doc = '![One](../private/a.jpg) ![Two](<my figure.pdf>) ![Unknown](other.svg)';
  const exported = new Blob([png], { type: 'image/png' });
  toBlob.mockImplementation((done) => done(exported));
  const result = await sharedExportImages(doc, images, controller.signal);
  expect(result).toEqual([
    { path: '../private/a.jpg', content: exported },
    { path: 'my figure.pdf', content: exported },
  ]);
  expect(toBlob).toHaveBeenCalledWith(expect.anything(), 'image/png', 0.9);
  expect(revoke).toHaveBeenCalledTimes(1);
  controller.abort();
  await expect(sharedExportImages(doc, images, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
});

it('reads each approved file once, rasterizes to a bounded preview and never transmits the original', async () => {
  const workspace = new MemoryWorkspace({
    'private/figures/a.png': 'private metadata',
    'private/figures/vector.svg': '<svg/>',
    'private/figures/p.pdf': 'non-public original',
    'private/figures/unselected.png': 'private',
  });
  const refs = sharedImageReferences(
    path,
    source + ' ![](../figures/vector.svg) ![](../figures/unselected.png) ![](../figures/p.pdf) ![](missing.png)',
  );
  const read = vi.spyOn(workspace, 'readBytes');
  const { drawImage, revoke } = canvasMock();
  const render = vi.spyOn(pdf, 'renderPdfFigurePreview').mockResolvedValue(new Blob([png]));
  const images = await prepareSharedImages(
    workspace,
    refs.filter((ref) => !ref.path.endsWith('unselected.png')),
  );
  expect(read.mock.calls.map(([path]) => path)).toEqual([
    'private/figures/a.png',
    'private/figures/vector.svg',
    'private/figures/p.pdf',
  ]);
  expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1536, 768);
  expect(render).toHaveBeenCalledOnce();
  expect(revoke).toHaveBeenCalledTimes(3);
  expect(images).toHaveLength(4);
  expect(images[0]!.bytes).toBe(images[1]!.bytes);
  expect(images.every((image) => image.bytes.length === webp.length)).toBe(true);
});

it('keeps previews beyond 4 MiB, skips broken or oversized sources and cancels in-progress reads', async () => {
  const workspace = new MemoryWorkspace({
    'private/chapters/a.png': 'a',
    'private/chapters/b.png': 'b',
    'private/chapters/bad.png': 'bad',
  });
  const refs = sharedImageReferences(path, '![](too-large.png) ![](bad.png) ![](a.png) ![](b.png)');
  vi.spyOn(workspace, 'stat').mockResolvedValueOnce({ kind: 'file', path: refs[0]!.path, size: 129 * 1024 * 1024 });
  const read = vi.spyOn(workspace, 'readBytes');
  const { toBlob, revoke } = canvasMock();
  const large = new Uint8Array(3 * 1024 * 1024);
  large.set(png);
  toBlob
    .mockImplementation((done) => done(new Blob([large])))
    .mockImplementationOnce((done) => done(new Blob(['not a preview'])));
  const images = await prepareSharedImages(workspace, refs);
  expect(read).toHaveBeenCalledTimes(3);
  expect(images.map((image) => image.reference)).toEqual(['a.png', 'b.png']);
  expect(revoke).toHaveBeenCalledTimes(3);
  const controller = new AbortController();
  read.mockImplementationOnce(async () => {
    controller.abort();
    return png;
  });
  await expect(prepareSharedImages(workspace, refs, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
});

class Wire extends EventTarget {
  readyState = 'open';
  bufferedAmount = 0;
  onbufferedamountlow?: () => void;
  onmessage?: (e: { data: unknown }) => void;
  peer?: Wire;
  frames: (string | ArrayBuffer)[] = [];
  send(data: string | ArrayBuffer) {
    this.frames.push(data);
    queueMicrotask(() => this.peer?.onmessage?.({ data }));
  }
  images() {
    return this.frames.filter(
      (frame): frame is ArrayBuffer => typeof frame !== 'string' && new Uint8Array(frame)[0] === IMAGE,
    );
  }
  rtc() {
    return this as unknown as RTCDataChannel;
  }
  close() {
    this.readyState = 'closed';
  }
}

it('sends one set of approved pixels per verified connection and never accepts uploads from guests', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  const host = new SharedDraft({ host: { source, path, workspaceId: 'private-id' }, alias: 'Host' });
  const guests = [new SharedDraft({ alias: 'A' }), new SharedDraft({ alias: 'B' })];
  const connect = async (index: number) => {
    const a = new Wire(),
      b = new Wire();
    a.peer = b;
    b.peer = a;
    host.connect(a.rtc(), index + 1);
    guests[index]!.connect(b.rtc());
    await vi.waitFor(() => expect(host.getSnapshot().synced).toBe(true), { interval: 5 });
    return { a, b };
  };
  try {
    const { a, b } = await connect(0);
    expect(a.images()).toHaveLength(0);
    host.images.share(previews);
    await vi.waitFor(() => expect(guests[0]!.images.getSnapshot()).toHaveLength(2), { interval: 5 });
    expect(a.images()).toHaveLength(4);
    expect(new TextDecoder().decode(a.images()[0])).not.toContain('private');
    const resources = guests[0]!.images.getSnapshot();
    expect(resources[0]!.content).toBe(resources[1]!.content);
    expect(resources[0]!.content).toMatchObject({ type: 'image/png', size: bytes.length });
    host.images.share(previews);
    guests[0]!.text.insert(0, '![](another/private.png)');
    const late = await connect(1);
    expect(late.a.images()).toHaveLength(4);
    expect(guests[1]!.images.getSnapshot()).toHaveLength(2);
    const retained = guests[1]!.images.getSnapshot();
    const resumed = await connect(1);
    expect(resumed.a.images()).toHaveLength(0);
    expect(guests[1]!.images.getSnapshot()).toBe(retained);
    // A replacement in the same slot needs its own complete transfer.
    guests[1]!.dispose();
    guests[1] = new SharedDraft({ alias: 'C' });
    const replacement = await connect(1);
    expect(replacement.a.images()).toHaveLength(4);
    expect(guests[1].images.getSnapshot()).toHaveLength(2);
    expect(a.images()).toHaveLength(4);
    b.send(a.images()[0]!);
    await vi.waitFor(() => expect(host.getSnapshot().writers).toHaveLength(2), { interval: 5 });
    expect(host.images.getSnapshot()).toHaveLength(2);
    expect(late.a.images()).toHaveLength(4);
  } finally {
    host.dispose();
    guests.forEach((guest) => guest.dispose());
  }
});

it('gives editing traffic priority and refuses extra, oversized, malformed or non-raster payloads', async () => {
  const wire = new Wire();
  const channel = new DraftChannel(wire.rtc(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
  const host = new DraftImages(),
    guest = new DraftImages();
  wire.bufferedAmount = 300000;
  host.share(previews);
  host.send(channel);
  await Promise.resolve();
  channel.send({ type: 'ack' });
  expect(wire.frames).toHaveLength(0);
  wire.bufferedAmount = 0;
  wire.onbufferedamountlow?.();
  expect(wire.frames[0]).toBe('{"type":"ack"}');
  expect(wire.images()).toHaveLength(4);
  const first = new Uint8Array(wire.images()[0]!, 1);
  expect(() => guest.receive(channel, first.slice(0, 4))).toThrow();
  expect(() => guest.receive(channel, new Uint8Array(8).fill(255))).toThrow();
  expect(guest.receive(channel, first)).toBe(false);
  guest.disconnect(channel);
  const receipts = wire.images().map((frame) => guest.receive(channel, new Uint8Array(frame, 1)));
  expect(receipts).toEqual([false, false, false, true]);
  expect(guest.getSnapshot()).toHaveLength(2);
  expect(() => guest.receive(channel, first)).toThrow();
  guest.disconnect(channel);
  expect(guest.transferBytes).toBe(host.transferBytes);
  expect(guest.transferBytes).toBeGreaterThan(0);
  expect(() =>
    new DraftImages().share([{ reference: 'x.png', bytes: new TextEncoder().encode('<svg onload="bad"></svg>') }]),
  ).toThrow();
  const tooWide = png.slice();
  tooWide[16] = 1;
  expect(() => new DraftImages().share([{ reference: 'x.png', bytes: tooWide }])).toThrow();
  expect(() => new DraftImages().share([{ reference: 'https://remote/x', bytes: png }])).toThrow();
  host.dispose();
  guest.dispose();
  channel.close();
});

it('offers saved Quarto figure outputs but excludes hidden and unrelated files', () => {
  const text = [
    '```{r fig-example}',
    'knitr::include_graphics("../figures/a.png")',
    '```',
    '',
    '```{r fig-skip, include=F}',
    'knitr::include_graphics("hidden.png")',
    '```',
  ].join('\n');
  expect(
    sharedImageReferences(path, text, ['private/figures/a.png', 'private/chapters/hidden.png', 'private/other.svg']),
  ).toEqual([{ path: 'private/figures/a.png', reference: '../figures/a.png' }]);
});

it('measures unique preview data once, gates old clients and ignores stale approvals', async () => {
  const data = new Uint8Array(5 * 1024 * 1024);
  data.set(png);
  const host = new DraftImages();
  const wire = new Wire();
  const channel = new DraftChannel(wire.rtc(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
  host.share([
    { reference: 'a.png', bytes: data },
    { reference: './a.png', bytes: data },
  ]);
  const legacy = vi.fn();
  host.send(channel, false, legacy);
  expect(legacy.mock.calls[0]![0].send).toBeUndefined();
  expect(host.transferBytes).toBeGreaterThan(data.length);
  expect(host.transferBytes).toBeLessThan(data.length + 100);
  host.disconnect(channel);
  const offer = vi.fn();
  host.send(channel, true, offer);
  host.disconnect(channel);
  offer.mock.calls[0]![0].send();
  await Promise.resolve();
  expect(wire.images()).toHaveLength(0);
  channel.close();
  host.dispose();
});
