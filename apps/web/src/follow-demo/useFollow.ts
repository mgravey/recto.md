import { useEffect, useMemo, useRef, useState } from 'react';
import * as Y from 'yjs';
import { documentBlockAt, type DocumentSnapshot } from '@recto/document';
import type { SharedDraft } from '../collaboration/draft.js';
import { blockProgress } from '../components/scroll-sync.js';
import { ScrollStore, useScrollState, type ScrollState } from '../hooks/scroll-store.js';
import { useEvent } from '../hooks/useEvent.js';

type Viewport = { anchor: Y.RelativePosition; alignment: ScrollState['alignment'] };

// Only the demo shares viewport positions. Ordinary rooms keep their existing wire protocol.
// A fresh presentation on each handoff prevents delayed scrolls from the previous presenter.
export class Presentation {
  private listeners = new Set<(point: Viewport) => void>();
  private latest?: Viewport;
  constructor(
    readonly presenter: number,
    readonly automatic: boolean,
  ) {}

  publish(point: Viewport) {
    this.latest = point;
    for (const receive of this.listeners) receive(point);
  }

  follow(receive: (point: Viewport) => void) {
    this.listeners.add(receive);
    if (this.latest) receive(this.latest);
    return () => {
      this.listeners.delete(receive);
    };
  }
}

export function resolveViewport(draft: SharedDraft, snapshot: DocumentSnapshot, anchor: Y.RelativePosition) {
  const pos = Y.createAbsolutePositionFromRelativePosition(anchor, draft.doc);
  if (pos?.type !== draft.text || snapshot.source !== draft.text.toString()) return;
  const block = documentBlockAt(snapshot.blocks, pos.index);
  if (block) return { target: block.id, progress: blockProgress(pos.index, block) };
}

export function useFollow(draft: SharedDraft, snapshot: DocumentSnapshot, stage: Presentation, layout: string) {
  const leading = draft.getSnapshot().self === stage.presenter;
  const [choice, setChoice] = useState<{ stage: Presentation; paused: boolean }>();
  const opted = choice?.stage === stage ? choice : undefined;
  const following = !leading && (opted ? !opted.paused : stage.automatic);
  const scroll = useMemo(() => new ScrollStore(), []);
  const position = useScrollState(scroll);
  const last = useRef<Viewport | undefined>(undefined);
  const pending = useRef<number | undefined>(undefined);
  const align = useEvent(() => {
    const viewport = last.current;
    const point = viewport && resolveViewport(draft, snapshot, viewport.anchor);
    if (point) scroll.set({ ...point, origin: 'command', alignment: viewport.alignment });
  });
  const publish = useEvent(() => {
    window.clearTimeout(pending.current);
    pending.current = undefined;
    if (leading && last.current) stage.publish(last.current);
  });
  const pause = useEvent(() => {
    if (following) setChoice({ stage, paused: true });
    scroll.set({ target: undefined });
  });

  useEffect(() => {
    scroll.set({ target: undefined });
    if (leading) {
      last.current ??= { anchor: Y.createRelativePositionFromTypeIndex(draft.text, 0), alignment: 'center' };
      publish();
      return () => {
        window.clearTimeout(pending.current);
        pending.current = undefined;
      };
    }
    if (following)
      return stage.follow((point) => {
        last.current = point;
        align();
      });
  }, [align, draft, leading, following, stage, publish, scroll]);

  // A text edit can change the block id even when the Yjs anchor hasn't moved.
  useEffect(() => {
    if (following) align();
  }, [align, following, snapshot]);
  useEffect(() => {
    // Re-issue even an unchanged target once the new pane has measured its layout.
    scroll.set({ target: undefined });
    const frame = requestAnimationFrame(align);
    return () => cancelAnimationFrame(frame);
  }, [layout, align, scroll]);

  useEffect(() => {
    let frame = 0;
    const edited = (_event: Y.YTextEvent, transaction: Y.Transaction) => {
      if (!transaction.local) return;
      pause();
      // CodeMirror publishes the local caret after the text transaction.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const anchor = draft.awareness.getLocalState()?.cursor?.head;
        if (anchor) {
          last.current = { anchor, alignment: 'reveal' };
          publish();
        }
      });
    };
    draft.text.observe(edited);
    return () => {
      draft.text.unobserve(edited);
      cancelAnimationFrame(frame);
    };
  }, [draft, pause, publish, stage]);

  const onScroll = (id: string, progress: number) => {
    const block = snapshot.blocks.find((block) => block.id === id);
    if (!block || draft.text.toString() !== snapshot.source) return;
    pause();
    const offset = block.from + Math.round((block.to - block.from) * progress);
    last.current = { anchor: Y.createRelativePositionFromTypeIndex(draft.text, offset), alignment: 'center' };
    // Always deliver the trailing sample, even for a short scroll.
    if (leading) pending.current ??= window.setTimeout(publish, 80);
  };
  const jump = (offset: number) => {
    last.current = { anchor: Y.createRelativePositionFromTypeIndex(draft.text, offset), alignment: 'center' };
    align();
    publish();
  };
  return {
    leading,
    following,
    paused: opted?.paused,
    position,
    onScroll,
    jump,
    pause,
    resume: () => setChoice({ stage, paused: false }),
  };
}
