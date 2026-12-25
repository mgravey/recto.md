import type { TableMapping } from '../collaboration/rendered-presence.js';

const identity = (_table: HTMLTableElement, x: number, y: number) => ({ x, y });
export const wholeTable: TableMapping = { encode: identity, decode: identity };

// Each row/column gets one equal interval in transit. Interpolate within
// the interval using the actual local boundaries, including wrapped cells.
// Leave the outside margin alone so crossing the table edge is continuous.
function mapAxis(fraction: number, edges: number[], decode: boolean) {
  if (fraction <= 0 || fraction >= 1 || edges.length < 2) return fraction;
  const count = edges.length - 1;
  const index = decode ? Math.floor(fraction * count) : edges.findIndex((edge) => edge > fraction) - 1;
  if (index < 0) return fraction;
  const start = edges[index]!;
  const span = edges[index + 1]! - start;
  if (!span) return fraction;
  return decode ? start + span * (fraction * count - index) : (index + (fraction - start) / span) / count;
}

function cells(table: HTMLTableElement, x: number, y: number, decode: boolean) {
  const box = table.getBoundingClientRect();
  const first = table.rows[0];
  if (!first || !box.width || !box.height) return { x, y };
  const columns = Array.from(first.cells, (cell) => (cell.getBoundingClientRect().left - box.left) / box.width);
  const rows = Array.from(table.rows, (row) => (row.getBoundingClientRect().top - box.top) / box.height);
  columns[0] = rows[0] = 0;
  columns.push(1);
  rows.push(1);
  return { x: mapAxis(x, columns, decode), y: mapAxis(y, rows, decode) };
}

export const byCell: TableMapping = {
  encode: (table, x, y) => cells(table, x, y, false),
  decode: (table, x, y) => cells(table, x, y, true),
};
