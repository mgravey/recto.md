import * as Y from 'yjs';
import type { TableMapping } from '../collaboration/rendered-presence.js';
import type { SharedDraft } from '../collaboration/draft.js';
import type { PointerDetail } from '../collaboration/draft-presence.js';

// One turn every three seconds. The presenter sees the continuous path.
// Followers receive samples through the same presence channel as hand motion.
export function circleTable(container: HTMLElement, draft: SharedDraft, offset: number, mapping: TableMapping) {
  const table = container
    .querySelector('.preview')
    ?.shadowRoot?.querySelector<HTMLTableElement>(`.mr-table[data-source-from="${offset}"] table`);
  if (!table) return;
  const { awareness } = draft;
  const pointer = Y.createRelativePositionFromTypeIndex(draft.text, offset);
  const marker = document.createElement('div');
  marker.className = 'circle-tip';
  marker.style.color = awareness.getLocalState()?.user.color;
  container.append(marker);
  let frame: number;
  let sent = -Infinity;
  const start = performance.now();
  const draw = (now: number) => {
    const box = table.getBoundingClientRect();
    const origin = container.getBoundingClientRect();
    const angle = (now - start) * ((2 * Math.PI) / 3000);
    const x = 0.5 + 0.52 * Math.cos(angle);
    const y = 0.5 + 0.58 * Math.sin(angle);
    marker.style.transform = `translate(${box.left - origin.left + box.width * x}px, ${box.top - origin.top + box.height * y}px)`;
    if (now - sent >= 50) {
      const pointerDetail: PointerDetail = { kind: 'table', ...mapping.encode(table, x, y) };
      awareness.setLocalState({ ...awareness.getLocalState(), pointer, pointerDetail });
      sent = now;
    }
    frame = requestAnimationFrame(draw);
  };
  frame = requestAnimationFrame(draw);
  return () => {
    cancelAnimationFrame(frame);
    marker.remove();
    const state = awareness.getLocalState();
    if (state?.pointer === pointer) awareness.setLocalState({ ...state, pointer: null, pointerDetail: null });
  };
}
