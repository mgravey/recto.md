// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { IDBFactory } from 'fake-indexeddb';
import { act, createElement, useSyncExternalStore } from 'react';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { createSelector, type CommentThread } from '@recto/comments';
import type { SourceRange } from '@recto/core';
import { button, changeValue, click, element, field, mountUi } from '../../test/ui-test-utils.js';
import { MAX_COMMENT_LENGTH, SharedDraft } from './draft.js';
import { reviewComments } from './review-comments.js';
import { useDraftComments } from './useDraftComments.js';

const source = 'one\r\ntwo\r\none';
const createdAt = '2026-04-04T00:00:00.000Z';
const privateThread: CommentThread = {
  id: 'existing',
  status: 'open',
  selector: createSelector(source, { from: 5, to: 13 }),
  messages: [{ id: 'project', author: { displayName: 'Ada', actorId: 'owner' }, body: 'Private note', createdAt }],
  createdAt,
  updatedAt: createdAt,
};

function setup(guest = false) {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('indexedDB', new IDBFactory());
  const draft = new SharedDraft({ alias: 'A', host: guest ? undefined : { path: 'doc.md', workspaceId: 'w', source } });
  const navigate = vi.fn();
  const onOpen = vi.fn();
  const reportError = vi.fn();
  const initial = {
    open: true,
    selection: { from: 8, to: 11 } as SourceRange | undefined,
    privateThreads: guest ? [] : [privateThread],
  };
  let latest!: ReturnType<typeof useDraftComments>;
  function Harness(props: typeof initial) {
    const state = useSyncExternalStore(draft.subscribe, draft.getSnapshot);
    latest = useDraftComments({ ...props, draft, state, navigate, onOpen, reportError });
    return latest.panel;
  }
  const { host, render } = mountUi(createElement(Harness, initial));
  onTestFinished(() => draft.dispose());
  return {
    host,
    draft,
    reportError,
    onOpen,
    navigate,
    comments: () => latest,
    show: (props: Partial<typeof initial>) => render(createElement(Harness, { ...initial, ...props })),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('shows project threads read-only in the standard panel and normalizes CRLF anchors', () => {
  const { host, draft, navigate, onOpen, comments } = setup();
  const card = element(host, '.comments-panel .thread-list article');
  expect(card.textContent).toContain('Private · Read only');
  expect(card.textContent).toContain('Private note');
  expect(element(card, '.thread-anchor').textContent).toBe('two\none');
  expect(card.querySelector('input, .message-header button')).toBeNull();
  expect(card.textContent).not.toMatch(/Resolve|Delete/);
  click(button(card, 'open'));
  expect(onOpen).toHaveBeenCalledOnce();
  expect(navigate).toHaveBeenCalledWith({ from: 4, to: 11 });
  expect(comments().activeId).toBe(privateThread.id);
  expect(draft.getSnapshot().comments).toHaveLength(0);
  expect(reviewComments(draft)).toHaveLength(0);
});

it('uses the ordinary composer, comment cards and replies, following live anchors through edits and save', async () => {
  const { host, draft, comments, show, navigate } = setup();
  const composer = () => field<HTMLTextAreaElement>(host, 'New comment');
  act(() => comments().completeSelection({ from: 8, to: 11 }));
  expect(document.activeElement).toBe(composer());
  expect(composer().maxLength).toBe(MAX_COMMENT_LENGTH);
  changeValue(composer(), 'Second occurrence');
  show({ open: false });
  expect(host.querySelector('textarea')).toBeNull();
  show({ open: true });
  expect(composer().value).toBe('Second occurrence');
  await act(async () => {
    composer().dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ctrlKey: true, key: 'Enter' }));
  });
  expect(composer().value).toBe('');
  const thread = draft.getSnapshot().comments[0]!;
  expect(reviewComments(draft)[0]?.selector.from).toBe(10);
  expect(host.querySelectorAll('.comments-panel article')).toHaveLength(2);
  const live = element(host, 'article');
  expect(live.textContent).toContain('Pending review');
  expect(live.textContent).not.toMatch(/Resolve|Delete|Edit/);
  act(() => draft.text.insert(0, 'x'));
  click(element(live, '.thread-anchor'));
  expect(navigate).toHaveBeenCalledWith({ from: 9, to: 12 });
  const reply = field<HTMLInputElement>(live, 'Reply');
  expect(reply.maxLength).toBe(MAX_COMMENT_LENGTH);
  changeValue(reply, 'Follow up');
  await act(async () => {
    reply.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
  });
  expect(reply.value).toBe('');
  expect(live.textContent).toContain('Follow up');
  await act(async () => draft.commentsSaved([thread.messages[0]!.id]));
  expect(live.textContent).toContain('Saved');
  expect(reviewComments(draft)[0]?.messages.map((message) => message.body)).toEqual(['Follow up']);
  show({ privateThreads: [{ ...privateThread, id: thread.id }] });
  expect(host.querySelectorAll('article')).toHaveLength(1);
  expect(host.textContent).not.toContain('Private note');
  act(() => draft.text.delete(9, 3));
  expect(comments().parsed.orphans).toEqual([thread.id]);
  expect(host.textContent).not.toContain('reattach');
  expect(host.querySelector('.thread-anchor')).toBeNull();
});

it('keeps unsent text on failed submission, pause and disconnect', async () => {
  const { host, draft, show, reportError } = setup();
  const composer = field(host, 'New comment');
  const add = button(host, 'Add comment');
  changeValue(composer, 'Still writing');
  show({ selection: undefined });
  expect(add.disabled).toBe(true);
  show({ selection: { from: 0, to: 0 } });
  const failure = new Error('Try again.');
  vi.spyOn(draft, 'addComment').mockRejectedValueOnce(failure);
  await act(async () => add.click());
  expect(reportError).toHaveBeenCalledWith(failure);
  expect(composer.value).toBe('Still writing');
  act(() => draft.pause(true));
  expect(add.disabled).toBe(true);
  expect(host.textContent).toContain('Posting is paused');
  act(() => draft.pause(false));
  await act(async () => add.click());
  expect(draft.commentRange(draft.getSnapshot().comments[0]!.id)).toEqual({ from: 0, to: 0 });
  const guest = setup(true);
  changeValue(field(guest.host, 'New comment'), 'Offline');
  expect(button(guest.host, 'Add comment').disabled).toBe(true);
  expect(guest.host.textContent).toContain('Reconnect to post');
  expect(guest.host.textContent).not.toContain('Private note');
});
