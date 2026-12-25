import type { PointerDetail } from './draft-presence.js';

const symbols = 'mi, mn, mo, mtext, ms';

// The visual widget and rendered preview use the same sanitized MathML.
// A one-based token number distinguishes repeated symbols without sending
// their text. Zero covers whitespace, fraction bars and other whole-math hits.
export function equationDetail(target: Element, point: { x: number; y: number }): PointerDetail | undefined {
  const math = target.closest('math');
  if (!math) return;
  const symbol = target.closest(symbols);
  const part = symbol ? Array.prototype.indexOf.call(math.querySelectorAll(symbols), symbol) + 1 : 0;
  const item = part > 0 && part <= 4096 ? symbol : null;
  const rect = (item ?? math).getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const x = Math.max(0, Math.min(1, (point.x - rect.left) / rect.width));
  const y = Math.max(0, Math.min(1, (point.y - rect.top) / rect.height));
  return { kind: 'math', part: item ? part : 0, x, y };
}

export function equationPoint(root: Element, detail: Extract<PointerDetail, { kind: 'math' }>) {
  const math = root.querySelector('math');
  const target = detail.part ? math?.querySelectorAll(symbols)[detail.part - 1] : math;
  const box = target?.getBoundingClientRect();
  if (!box?.width || !box.height) return;
  return { x: box.left + detail.x * box.width, y: box.top + detail.y * box.height };
}
