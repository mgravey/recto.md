// @vitest-environment jsdom
import { act } from 'react';
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { workspacePath } from '@recto/core';
import { DocumentSession } from '@recto/document';
import { SharedDraft } from '../collaboration/draft.js';
import { mountHook } from '../hooks/hook-test-utils.js';
import { resolveViewport } from '../collaboration/viewport.js';
import { Presentation, useFollow } from './useFollow.js';

const source = '# One\n\nfirst paragraph\n\n# Two\n\nsecond paragraph';
const path = workspacePath('demo.md');
const snapshot = new DocumentSession(path, source).snapshot();
let draft: SharedDraft;
const mounts: { unmount(): void }[] = [];

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.useFakeTimers();
  draft = new SharedDraft({ alias: 'A', host: { source, path, workspaceId: 'demo' }, memoryOnly: true });
});
afterEach(() => {
  for (const mount of mounts.splice(0)) mount.unmount();
  draft.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function pane(initial: Presentation) {
  const ui = mountHook((stage: Presentation) => useFollow(draft, snapshot, stage, 'Source'), initial);
  mounts.push(ui);
  return ui;
}

function present(stage: Presentation, block: number) {
  const anchor = Y.createRelativePositionFromTypeIndex(draft.text, snapshot.blocks[block]!.from);
  act(() => stage.publish({ anchor, alignment: 'center' }));
}

it('requires a new opt-in on handoff and resumes at the most recent shared point', () => {
  const first = new Presentation(1, false);
  const ui = pane(first);
  present(first, 1);
  expect(ui.current.following).toBe(false);
  expect(ui.current.position.target).toBeUndefined();
  act(ui.current.resume);
  expect(ui.current.position.target).toBe(snapshot.blocks[1]!.id);
  act(() => ui.current.onScroll(snapshot.blocks[0]!.id, 0));
  present(first, 2);
  expect(ui.current.paused).toBe(true);
  expect(ui.current.position.target).toBeUndefined();
  act(ui.current.resume);
  expect(ui.current.position.target).toBe(snapshot.blocks[2]!.id);
  const next = new Presentation(2, false);
  ui.render(next);
  present(next, 3);
  expect(ui.current.following).toBe(false);
  act(ui.current.resume);
  present(first, 0);
  expect(ui.current.position.target).toBe(snapshot.blocks[3]!.id);
});

it('automatically follows each presenter, leaving other viewers active during a local pause', () => {
  const stage = new Presentation(2, true);
  const left = pane(stage);
  const right = pane(stage);
  act(left.current.pause);
  present(stage, 3);
  expect(left.current.position.target).toBeUndefined();
  expect(right.current.position.target).toBe(snapshot.blocks[3]!.id);
  const next = new Presentation(1, true);
  present(next, 1);
  left.render(next);
  expect(left.current.position.target).toBe(snapshot.blocks[1]!.id);
  act(() => draft.text.insert(0, 'edit'));
  expect(left.current.paused).toBe(true);
});

it('coalesces scrolls and cancels pending broadcasts when the presenter changes', () => {
  const stage = new Presentation(0, true);
  const received = vi.fn();
  stage.follow(received);
  const ui = pane(stage);
  expect(ui.current.leading).toBe(true);
  received.mockClear();
  const block = snapshot.blocks[1]!;
  act(() => {
    ui.current.onScroll(block.id, 0);
    ui.current.onScroll(block.id, 0.5);
    vi.advanceTimersByTime(80);
  });
  expect(received).toHaveBeenCalledTimes(1);
  expect(resolveViewport(draft, snapshot, received.mock.calls[0]![0].anchor)?.progress).toBeCloseTo(0.5);
  act(() => ui.current.jump(snapshot.blocks[2]!.from));
  expect(ui.current.position.target).toBe(snapshot.blocks[2]!.id);
  act(() => ui.current.onScroll(block.id, 0.8));
  ui.render(new Presentation(1, false));
  act(() => {
    vi.advanceTimersByTime(100);
  });
  expect(received).toHaveBeenCalledTimes(2);
});

it('waits for the matching document and follows an anchor when an edit changes block ids', () => {
  const anchor = Y.createRelativePositionFromTypeIndex(draft.text, snapshot.blocks[2]!.from);
  draft.text.insert(0, 'new block\n\n');
  expect(resolveViewport(draft, snapshot, anchor)).toBeUndefined();
  const updated = new DocumentSession(path, draft.source()).snapshot();
  expect(resolveViewport(draft, updated, anchor)).toEqual({ target: updated.blocks[3]!.id, progress: 0 });
});
