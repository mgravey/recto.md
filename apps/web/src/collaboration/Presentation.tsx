import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Eye, Pause, Radio } from 'lucide-react';
import * as Y from 'yjs';
import type { DocumentSnapshot } from '@recto/document';
import { useEvent } from '../hooks/useEvent.js';
import type { ScrollStore } from '../hooks/scroll-store.js';
import { remoteId, type SharedViewport, type Writer } from './draft-presence.js';
import type { SharedDraft } from './draft.js';
import { resolveViewport } from './viewport.js';

interface Choice {
  id: number;
  session: string;
}

const Presentation = createContext<
  | {
      choice: Choice | undefined;
      choose: (next?: Choice) => void;
    }
  | undefined
>(undefined);

export function PresentationProvider({ children }: { children: ReactNode }) {
  const [choice, choose] = useState<Choice>();
  const value = useMemo(() => ({ choice, choose }), [choice]);
  return <Presentation.Provider value={value}>{children}</Presentation.Provider>;
}

function remote(draft: SharedDraft, id: number): SharedViewport | undefined {
  return draft.awareness.states.get(remoteId(id))?.viewport;
}

export function PresentationButton({ draft, writer }: { draft: SharedDraft; writer: Writer }) {
  const { choice, choose } = useContext(Presentation)!;
  const self = draft.getSnapshot().self === writer.id;
  const subscribe = useEvent((notify: () => void) => {
    draft.awareness.on('change', notify);
    return () => draft.awareness.off('change', notify);
  });
  const session = useSyncExternalStore(subscribe, () => remote(draft, writer.id)?.session);
  if (!self && !session) return null;
  const active = choice?.id === writer.id && (self || choice.session === session);
  const title = self
    ? active
      ? 'Stop presenting'
      : 'Present my view'
    : (active ? 'Pause following ' : 'Follow ') + writer.name;
  return (
    <button
      className="presentation-control"
      title={title}
      aria-label={title}
      aria-pressed={active}
      onClick={() => choose(active ? undefined : { id: writer.id, session: session ?? crypto.randomUUID() })}
    >
      {self ? <Radio /> : active ? <Pause /> : <Eye />}
    </button>
  );
}

// The local choice never leaves this browser. Only presenting adds a
// document-relative point to the existing transient cursor message.
export function usePresentation(
  draft: SharedDraft,
  snapshot: DocumentSnapshot,
  scroll: ScrollStore,
  enabled: boolean,
  layout: string,
) {
  const { choice, choose } = useContext(Presentation)!;
  const presenting = choice?.id === draft.getSnapshot().self;
  const publish = useEvent((session: string) => {
    if (snapshot.source !== draft.text.toString()) return;
    const { target, progress, alignment } = scroll.get();
    const block = snapshot.blocks.find((b) => b.id === target);
    // A block id can change during an edit. Keep the existing relative
    // anchor until the new selection arrives instead of jumping to the top.
    if (!block && draft.awareness.getLocalState()?.viewport) return;
    const offset = block ? block.from + Math.round((block.to - block.from) * Math.max(0, Math.min(1, progress))) : 0;
    const anchor = Y.createRelativePositionFromTypeIndex(draft.text, offset);
    draft.awareness.setLocalStateField('viewport', { session, anchor, alignment: block ? alignment : 'center' });
  });
  useEffect(() => {
    if (!choice) return;
    if (!enabled) {
      choose();
      return;
    }
    if (!presenting) return;
    let timer: number | undefined;
    let typing = false;
    const send = () => {
      timer = undefined;
      const caret = typing && draft.awareness.getLocalState()?.cursor?.head;
      typing = false;
      if (caret)
        draft.awareness.setLocalStateField('viewport', { session: choice.session, anchor: caret, alignment: 'reveal' });
      else publish(choice.session);
    };
    send();
    const edited = (_event: Y.YTextEvent, transaction: Y.Transaction) => {
      if (!transaction.local) return;
      typing = true;
      timer ??= window.setTimeout(send, 80);
    };
    draft.text.observe(edited);
    const unsubscribe = scroll.subscribe(() => {
      if (scroll.get().alignment === 'center') typing = false;
      timer ??= window.setTimeout(send, 80);
    });
    return () => {
      draft.text.unobserve(edited);
      unsubscribe();
      window.clearTimeout(timer);
      if (draft.awareness.getLocalState()?.viewport) draft.awareness.setLocalStateField('viewport', null);
    };
  }, [choice, choose, draft, enabled, presenting, publish, scroll]);

  const following = enabled && choice && !presenting ? choice : undefined;
  useEffect(() => {
    if (!following) return;
    let last: SharedViewport | undefined;
    const align = () => {
      const current = remote(draft, following.id);
      if (current?.session !== following.session) return choose();
      // Ignore unrelated mouse and selection updates at the same viewport.
      if (last?.alignment === current.alignment && Y.compareRelativePositions(last.anchor, current.anchor)) return;
      const point = resolveViewport(draft, snapshot, current.anchor);
      if (point) {
        last = current;
        scroll.set({ ...point, origin: 'command', alignment: current.alignment });
      }
    };
    const edited = (_event: Y.YTextEvent, transaction: Y.Transaction) => {
      if (transaction.local) choose();
    };
    align();
    draft.text.observe(edited);
    draft.awareness.on('change', align);
    return () => {
      draft.text.unobserve(edited);
      draft.awareness.off('change', align);
    };
  }, [following, choose, draft, snapshot, scroll, layout]);
  return useEvent(() => {
    if (following) choose();
  });
}
