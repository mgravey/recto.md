import type { TableMapping } from './rendered-presence.js';

const identity = (_table: HTMLTableElement, x: number, y: number) => ({ x, y });
export const wholeTable: TableMapping = { encode: identity, decode: identity };

// Each row/column gets one equal interval in transit. Interpolate within
// the interval using the actual local boundaries, including wrapped cells.
// Leave the outside margin alone so crossing the table edge is continuous.
function mapAxis(fraction: number, count: number, edge: (i: number) => number, decode: boolean) {
  if (fraction <= 0 || fraction >= 1 || count <= 1) return fraction;
  // Read only the boundaries we need, even in a long results table.
  let index = Math.floor(fraction * count);
  if (!decode) {
    index = 0;
    let end = count;
    while (end - index > 1) {
      const mid = Math.floor((index + end) / 2);
      if (edge(mid) <= fraction) index = mid;
      else end = mid;
    }
  }
  const start = index ? edge(index) : 0;
  const span = (index + 1 === count ? 1 : edge(index + 1)) - start;
  if (span <= 0) return fraction;
  return decode ? start + span * (fraction * count - index) : (index + (fraction - start) / span) / count;
}

function cells(table: HTMLTableElement, x: number, y: number, decode: boolean) {
  const box = table.getBoundingClientRect();
  const first = table.rows[0];
  if (!first || !box.width || !box.height) return { x, y };
  const column = (i: number) => (first.cells[i]!.getBoundingClientRect().left - box.left) / box.width;
  const row = (i: number) => (table.rows[i]!.getBoundingClientRect().top - box.top) / box.height;
  return { x: mapAxis(x, first.cells.length, column, decode), y: mapAxis(y, table.rows.length, row, decode) };
}

export const byCell: TableMapping = {
  encode: (table, x, y) => cells(table, x, y, false),
  decode: (table, x, y) => cells(table, x, y, true),
};
