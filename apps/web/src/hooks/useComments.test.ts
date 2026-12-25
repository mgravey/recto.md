// @vitest-environment jsdom
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { workspacePath } from '@recto/core';
import { DocumentSession } from '@recto/document';
import { createSelector, type CommentThread } from '@recto/comments';
import { defaultSettings } from '@recto/settings';
import { MemoryWorkspace } from '@recto/workspace';
import { mountHook } from './hook-test-utils.js';
import { brokenCommentsNotice, useComments } from './useComments.js';

it('isolates drafts and replies for the same path and thread ID in different folders', () => {
  const path = workspacePath('draft.md');
  function open(workspaceId: string | undefined) {
    const session = new DocumentSession(path, 'Text');
    return {
      workspace: new MemoryWorkspace({ [path]: 'Text' }),
      workspaceId,
      session,
      snapshot: session.snapshot(),
      selection: { from: 0, to: 4 },
      reviewing: false,
      git: undefined,
      profile: defaultSettings().profile,
      saveDocument: vi.fn(),
      setNotice: vi.fn(),
      reportError: vi.fn(),
      onCommentsWritten: vi.fn(),
    };
  }
  const hook = mountHook(useComments, open('one'));
  try {
    act(() => {
      hook.current.setBody('Draft');
      hook.current.setReplies({ thread: 'Reply' });
      hook.current.clear();
    });
    hook.render(open('two'));
    expect(hook.current).toMatchObject({ body: '', replies: {} });
    act(() => hook.current.clear());
    hook.render(open('one'));
    expect(hook.current).toMatchObject({ body: 'Draft', replies: { thread: 'Reply' } });
    hook.render(open(undefined));
    act(() => {
      hook.current.setBody('Unknown folder');
      hook.current.clear();
    });
    hook.render(open(undefined));
    expect(hook.current.body).toBe('');
    hook.render(open('one'));
    expect(hook.current.body).toBe('Draft');
    expect(hook.current.hasDrafts('one')).toBe(true);
    expect(hook.current.hasDrafts('two')).toBe(false);
    act(() => hook.current.forgetDrafts('one'));
    expect(hook.current.hasDrafts('one')).toBe(false);
    expect(hook.current.body).toBe('');
  } finally {
    hook.unmount();
  }
});

it('keeps embedded migration data without displaying a deleted sidecar thread', () => {
  const path = workspacePath('draft.md');
  const session = new DocumentSession(path, 'Text');
  const embedded: CommentThread = {
    id: 'old',
    selector: createSelector('Text', { from: 0, to: 4 }),
    status: 'open',
    messages: [],
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  };
  const hook = mountHook(useComments, {
    workspace: new MemoryWorkspace({ [path]: 'Text' }),
    session,
    snapshot: session.snapshot(),
    selection: undefined,
    reviewing: false,
    git: undefined,
    profile: defaultSettings().profile,
    saveDocument: vi.fn(),
    setNotice: vi.fn(),
    reportError: vi.fn(),
    onCommentsWritten: vi.fn(),
  });
  try {
    act(() => {
      hook.current.adopt([], [embedded], [], path);
    });
    expect(hook.current.legacy.current).toEqual([embedded]);
    expect(hook.current.located?.threads).toEqual([]);
  } finally {
    hook.unmount();
  }
});

describe('brokenCommentsNotice', () => {
  const path = workspacePath('a.md');
  it('lists unreadable threads of the open document or of unknown documents', () => {
    const notice = brokenCommentsNotice(
      [
        { id: 't1', document: path, error: 'bad YAML' },
        { id: 't2', error: 'merge conflict' },
        { id: 't3', document: workspacePath('b.md'), error: 'x' },
      ],
      path,
    );
    expect(notice).toMatch(/^2 comment thread\(s\)/);
    expect(notice).toContain('t1 (bad YAML); t2 (merge conflict)');
    expect(notice).toContain('.markroot/comments');
    expect(notice).not.toContain('t3');
  });
  it('returns undefined when nothing relevant is broken', () => {
    expect(brokenCommentsNotice([{ id: 't3', document: workspacePath('b.md'), error: 'x' }], path)).toBeUndefined();
  });
});
