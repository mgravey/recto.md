import { SharedDraft } from '../collaboration/draft.js';

// MessagePort carries ordered strings and ArrayBuffers between local replicas.
// Use the real draft handshake, edit and presence paths without network access.
function localChannel(port: MessagePort) {
  return Object.assign(port, {
    readyState: 'open',
    bufferedAmount: 0,
    send: (frame: string | ArrayBuffer) => port.postMessage(frame),
  }) as unknown as RTCDataChannel;
}

export function demoRoom(source: string) {
  const host = new SharedDraft({
    alias: 'Ada',
    host: { source, workspaceId: 'demo', path: 'field-notes.md' },
    memoryOnly: true,
    precisePointers: true,
  });
  const guest = (alias: string, slot: number) => {
    const draft = new SharedDraft({ alias, memoryOnly: true, precisePointers: true });
    const { port1, port2 } = new MessageChannel();
    host.connect(localChannel(port1), slot);
    draft.connect(localChannel(port2));
    return draft;
  };
  return [host, guest('Ben', 1), guest('Camille', 2)] as const;
}
