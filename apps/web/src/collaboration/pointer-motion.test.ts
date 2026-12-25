// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PointerMotion } from './pointer-motion.js';

let motion: PointerMotion;
let arrow: HTMLElement;
let time: number;
let frame: FrameRequestCallback | undefined;

beforeEach(() => {
  time = 0;
  motion = new PointerMotion();
  arrow = document.body.appendChild(document.createElement('div'));
  vi.spyOn(performance, 'now').mockImplementation(() => time);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    expect(frame).toBeUndefined();
    frame = callback;
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {
    frame = undefined;
  });
});

afterEach(() => {
  frame = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function tick(at: number) {
  time = at;
  const draw = frame;
  frame = undefined;
  draw?.(time);
}

it('replays the actual path between samples at 150 ms, then stops drawing', () => {
  motion.move(arrow, 0, 0);
  expect(arrow.style.transform).toBe('translate(0px, 0px)');
  expect(frame).toBeUndefined();
  tick(50);
  motion.move(arrow, 100, 0);
  tick(100);
  motion.move(arrow, 100, 60);
  tick(149);
  expect(arrow.style.transform).toBe('translate(0px, 0px)');
  tick(175);
  expect(arrow.style.transform).toBe('translate(50px, 0px)');
  tick(225);
  expect(arrow.style.transform).toBe('translate(100px, 30px)');
  tick(250);
  expect(arrow.style.transform).toBe('translate(100px, 60px)');
  expect(frame).toBeUndefined();
});

it('temporarily absorbs uneven arrivals and returns to the selected delay after a pause', () => {
  motion.move(arrow, 0, 0);
  tick(125);
  motion.move(arrow, 175, 175);
  tick(275);
  expect(arrow.style.transform).toBe('translate(125px, 125px)');
  tick(325);
  expect(arrow.style.transform).toBe('translate(175px, 175px)');
  tick(900);
  motion.move(arrow, 25, 25);
  tick(975);
  expect(arrow.style.transform).toBe('translate(100px, 100px)');
  tick(1050);
  expect(arrow.style.transform).toBe('translate(25px, 25px)');
  expect(frame).toBeUndefined();
});

it('caps adaptive playback at half a second and drops detached arrows independently', () => {
  const other = document.body.appendChild(document.createElement('div'));
  motion.setDelay(500);
  motion.move(arrow, 0, 0);
  motion.move(other, 25, 50);
  tick(200);
  motion.move(arrow, 200, 200);
  motion.move(other, 75, 0);
  other.remove();
  tick(600);
  expect(arrow.style.transform).toBe('translate(100px, 100px)');
  expect(other.style.transform).toBe('translate(25px, 50px)');
  tick(700);
  expect(arrow.style.transform).toBe('translate(200px, 200px)');
  expect(frame).toBeUndefined();
});

it('flushes in-flight motion at zero and suppresses the normal CSS transition', () => {
  motion.move(arrow, 0, 0);
  tick(50);
  motion.move(arrow, 50, 20);
  motion.setDelay(0);
  expect(arrow.style.transform).toBe('translate(50px, 20px)');
  motion.move(arrow, 30, 30);
  expect(arrow.style.transition).toBe('none');
  expect(arrow.style.transform).toBe('translate(30px, 30px)');
  expect(frame).toBeUndefined();
});

it('reprojects the buffered path when the table moves or resizes mid-gesture', () => {
  const box = { left: 20, top: 50, width: 100, height: 100 };
  motion.move(arrow, 20, 50, box);
  tick(50);
  motion.move(arrow, 120, 150, box);
  tick(100);
  motion.move(arrow, 500, 700, { left: 100, top: 500, width: 400, height: 200 });
  tick(175);
  expect(arrow.style.transform).toBe('translate(300px, 600px)');
  tick(200);
  expect(arrow.style.transform).toBe('translate(500px, 700px)');
  expect(frame).toBeUndefined();
});

it('starts a new path when crossing tables, without replaying old samples on the next table', () => {
  const box = { left: 0, top: 0, width: 100, height: 100, anchor: 1 };
  motion.move(arrow, 10, 20, box);
  tick(50);
  motion.move(arrow, 60, 30, box);
  motion.move(arrow, 70, 80, { ...box, anchor: 23 });
  tick(175);
  expect(arrow.style.transform).toBe('translate(70px, 80px)');
  expect(frame).toBeUndefined();
});
