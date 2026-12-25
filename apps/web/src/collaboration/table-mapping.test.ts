// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { byCell, wholeTable } from './table-mapping.js';

function table(splitX: number, splitY: number) {
  const grid = document.createElement('table');
  grid.getBoundingClientRect = () => new DOMRect(10, 20, 100, 100);
  for (const y of [0, splitY]) {
    const row = grid.insertRow();
    row.getBoundingClientRect = () => new DOMRect(10, 20 + y, 100, 10);
    for (const x of [0, splitX]) row.insertCell().getBoundingClientRect = () => new DOMRect(10 + x, 20 + y, 10, 10);
  }
  return grid;
}

it('keeps the same cell and its local fractions across unequal rows and columns', () => {
  const source = table(20, 60);
  const target = table(40, 20);
  const sample = byCell.encode(source, 0.3, 0.3);
  const point = byCell.decode(target, sample.x, sample.y);
  expect(point.x).toBeCloseTo(0.475);
  expect(point.y).toBeCloseTo(0.1);
  expect(wholeTable.decode(target, 0.3, 0.3)).toEqual({ x: 0.3, y: 0.3 });
});

it('preserves the outer margin and maps cell borders continuously', () => {
  const source = table(20, 60);
  const target = table(40, 20);
  for (const x of [0.1999999, 0.2, 0.2000001]) {
    const sample = byCell.encode(source, x, -0.05);
    const point = byCell.decode(target, sample.x, sample.y);
    expect(point.x).toBeCloseTo(0.4, 5);
    expect(point.y).toBe(-0.05);
  }
});
