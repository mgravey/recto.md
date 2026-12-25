import { useState, useCallback, useMemo, useEffect, useRef, useId } from 'react';
import { Search, X } from 'lucide-react';
import { searchDocument, type DocumentSnapshot } from '@recto/document';
import type { SourceRange } from '@recto/core';
import type { ScrollStore } from './scroll-store.js';

export function lineAt(source: string, offset: number): number {
  return source.slice(0, offset).split('\n').length;
}

export function useDocumentFind({
  snapshot,
  scroll,
  select,
  setSourceCursorTarget,
  showSource,
}: {
  snapshot: DocumentSnapshot | undefined;
  scroll: ScrollStore;
  select(range: SourceRange): void;
  setSourceCursorTarget(offset: number | undefined): void;
  showSource(): void;
}) {
  const searchInput = useRef<HTMLInputElement>(null);
  const lineInputId = useId();
  const [search, setSearch] = useState('');
  const [regularExpression, setRegularExpression] = useState(false);
  const [matchCursor, setMatchCursor] = useState(-1);
  const [findOpen, setFindOpen] = useState(false);
  const [lineInput, setLineInput] = useState('');
  const [goToLine, setGoToLine] = useState<number>();
  const matches = useMemo(
    () => (snapshot ? searchDocument(snapshot, search, { regularExpression }) : []),
    [snapshot, search, regularExpression],
  );
  useEffect(() => {
    if (!findOpen) return;
    const timer = window.setTimeout(() => searchInput.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [findOpen]);

  const openFind = useCallback(() => {
    setFindOpen(true);
    window.setTimeout(() => searchInput.current?.focus(), 0);
  }, []);
  function navigateMatch(direction: -1 | 1) {
    if (!snapshot || !matches.length) return;
    const nextIndex =
      matchCursor < 0
        ? direction > 0
          ? 0
          : matches.length - 1
        : (matchCursor + direction + matches.length) % matches.length;
    const match = matches[nextIndex]!;
    setMatchCursor(nextIndex);
    select({ from: match.from, to: match.to });
    setGoToLine(undefined);
    window.setTimeout(() => setGoToLine(lineAt(snapshot.source, match.from)), 0);
    setSourceCursorTarget(undefined);
    window.setTimeout(() => setSourceCursorTarget(match.from), 0);
    if (match.blockId) scroll.set({ origin: 'command', alignment: 'reveal', progress: 0, target: match.blockId });
  }

  const findBar = findOpen && (
    <div className="findbar" role="search">
      <Search size={15} />
      <input
        ref={searchInput}
        aria-label="Find in source and rendered view"
        value={search}
        onChange={(event) => {
          setSearch(event.target.value);
          setMatchCursor(-1);
        }}
        placeholder="Find in source and rendered view"
      />
      <button
        className={regularExpression ? 'find-option active' : 'find-option'}
        onClick={() => {
          setRegularExpression((value) => !value);
          setMatchCursor(-1);
        }}
        title="Use regular expression"
        aria-label="Use regular expression"
        aria-pressed={regularExpression}
      >
        .*
      </button>
      <button
        className="find-step"
        disabled={!matches.length}
        onClick={() => navigateMatch(-1)}
        title="Previous match"
        aria-label="Previous match"
      >
        ↑
      </button>
      <button
        className="find-step"
        disabled={!matches.length}
        onClick={() => navigateMatch(1)}
        title="Next match"
        aria-label="Next match"
      >
        ↓
      </button>
      <span aria-live="polite">{matches.length} source matches</span>
      <form
        className="goto-line"
        onSubmit={(event) => {
          event.preventDefault();
          const line = Number.parseInt(lineInput, 10);
          if (Number.isFinite(line) && line > 0) {
            showSource();
            setGoToLine(undefined);
            window.setTimeout(() => setGoToLine(line), 0);
          }
        }}
      >
        <label htmlFor={lineInputId}>Line</label>
        <input
          id={lineInputId}
          inputMode="numeric"
          value={lineInput}
          onChange={(event) => setLineInput(event.target.value.replace(/\D/g, ''))}
          placeholder="#"
        />
        <button type="submit">Go</button>
      </form>
      <button
        onClick={() => {
          setSearch('');
          setFindOpen(false);
        }}
        title="Close find"
        aria-label="Close find"
      >
        <X size={15} />
      </button>
    </div>
  );
  return {
    findOpen,
    setFindOpen,
    openFind,
    search,
    setSearch,
    regularExpression,
    goToLine,
    setGoToLine,
    setLineInput,
    findBar,
  };
}
