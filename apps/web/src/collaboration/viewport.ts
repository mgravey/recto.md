import * as Y from 'yjs';
import { documentBlockAt, type DocumentSnapshot } from '@recto/document';
import { blockProgress } from '../components/scroll-sync.js';
import type { SharedDraft } from './draft.js';

export function resolveViewport(draft: SharedDraft, snapshot: DocumentSnapshot, anchor: Y.RelativePosition) {
  const pos = Y.createAbsolutePositionFromRelativePosition(anchor, draft.doc);
  if (pos?.type !== draft.text || snapshot.source !== draft.text.toString()) return;
  const block = documentBlockAt(snapshot.blocks, pos.index);
  if (block) return { target: block.id, progress: blockProgress(pos.index, block) };
}
