import { useMemo, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowDownToLine, Minus, MousePointer2, Pause, Play, Plus, Radio, RotateCcw, UserPlus } from 'lucide-react';
import { workspacePath } from '@recto/core';
import { DocumentSession } from '@recto/document';
import { defaultSettings } from '@recto/settings';
import { BrandMark } from '../components/BrandMark.js';
import { useSharedEditors } from '../collaboration/SharedEditor.js';
import { SharedPreview } from '../collaboration/SharedPreview.js';
import type { SharedDraft } from '../collaboration/draft.js';
import { usePreviewRender } from '../hooks/usePreviewRender.js';
import { useEvent } from '../hooks/useEvent.js';
import { Presentation, useFollow } from './useFollow.js';
import { demoRoom } from './room.js';
import source from './field-notes.md?raw';
import '../editor-styles.js';
import './style.css';

const empty = [] as const;
const modes = ['Source', 'Visual', 'Rendered'] as const;
const room = demoRoom(source);
const path = workspacePath('field-notes.md');
const noop = () => {};

function Participant({
  draft,
  stage,
  pointers,
  layout,
}: {
  draft: SharedDraft;
  stage: Presentation;
  pointers: boolean;
  layout: string;
}) {
  const state = useSyncExternalStore(draft.subscribe, draft.getSnapshot);
  const self = state.writers.find((w) => w.id === state.self)!;
  const [mode, setMode] = useState<(typeof modes)[number]>(modes[state.self] ?? 'Rendered');
  const [scale, setScale] = useState(0);
  const [paper, setPaper] = useState(false);
  const [error, setError] = useState('');
  const settings = useMemo(() => {
    const defaults = defaultSettings();
    return {
      ...defaults,
      viewerA4: paper,
      sourceFontSize: defaults.sourceFontSize + scale,
      viewerFontSize: defaults.viewerFontSize + scale,
      viewerA4FontSize: defaults.viewerA4FontSize + scale,
    };
  }, [scale, paper]);
  const snapshot = useMemo(() => new DocumentSession(path, state.source).snapshot(), [state.source]);
  const follow = useFollow(draft, snapshot, stage, [layout, mode, scale, paper].join('/'));
  const { position, leading, following, onScroll, pause } = follow;
  const { rendered, renderedSnapshot, renderedCurrent } = usePreviewRender({
    previewSnapshot: mode === 'Rendered' ? snapshot : undefined,
    workspace: undefined,
    citations: empty,
    sharedImages: empty,
    allowRemoteResources: false,
    baseSource: undefined,
    reportError: useEvent((reason: unknown) => setError(String(reason))),
  });

  const editors = useSharedEditors({
    draft,
    settings,
    locked: false,
    pointers,
    visual: mode === 'Visual',
    hideSource: mode !== 'Source',
    visualPosition: position,
    onVisualScroll: onScroll,
    sourceProps: {
      path,
      value: snapshot.source,
      workspacePaths: empty,
      blocks: snapshot.blocks,
      dark: false,
      showTrackChanges: false,
      search: '',
      regularExpression: false,
      fontFamily: settings.sourceFont,
      fontSize: settings.sourceFontSize,
      scrollAlignment: position.alignment,
      scrollTarget: position.target,
      scrollProgress: position.progress,
      onScroll,
      onFind: noop,
      onSave: noop,
    },
  });
  const presenterName = state.writers.find((w) => w.id === stage.presenter)?.name;
  return (
    <section className="person" aria-label={self.name} data-leading={leading}>
      <header>
        <span className="avatar" style={{ background: self.color }}>
          {self.name[0]}
        </span>
        <strong>{self.name}</strong>
        <span className="role">{self.id === 0 ? 'Host' : 'Guest'}</span>
        {leading ? (
          <span className="live">
            <Radio size={15} />
            Presenting
          </span>
        ) : (
          <button className={following ? 'follow' : 'resume'} onClick={following ? pause : follow.resume}>
            {following ? (
              <>
                <Pause size={14} />
                Pause following
              </>
            ) : (
              <>
                <Play size={14} />
                {follow.paused ? 'Resume following' : 'Follow ' + presenterName}
              </>
            )}
          </button>
        )}
      </header>
      <div className="view-tools">
        <div className="segmented" role="group" aria-label="View">
          {modes.map((m) => (
            <button key={m} aria-pressed={mode === m} onClick={() => setMode(m)}>
              {m}
            </button>
          ))}
        </div>
        {mode === 'Rendered' && (
          <button aria-pressed={paper} onClick={() => setPaper(!paper)}>
            A4
          </button>
        )}
        <div className="size-controls">
          <button aria-label="Smaller text" disabled={scale <= -4} onClick={() => setScale(scale - 1)}>
            <Minus size={14} />
          </button>
          <span>
            {mode === 'Source'
              ? settings.sourceFontSize
              : paper && mode === 'Rendered'
                ? settings.viewerA4FontSize + 'pt'
                : settings.viewerFontSize}
          </span>
          <button aria-label="Larger text" disabled={scale >= 8} onClick={() => setScale(scale + 1)}>
            <Plus size={14} />
          </button>
        </div>
      </div>
      {(state.error || error) && <p role="alert">{state.error || error}</p>}
      <div className="document">
        <div hidden={mode !== 'Source'} className="source-slot">
          {editors.source}
        </div>
        {mode === 'Visual' && editors.visual}
        {mode === 'Rendered' && (
          <div className="right-scroll">
            <SharedPreview
              draft={draft}
              pointers={pointers}
              settings={settings}
              images={empty}
              position={position}
              rendered={rendered}
              renderedSnapshot={renderedSnapshot}
              current={renderedCurrent}
              search=""
              regularExpression={false}
              onScroll={renderedCurrent ? onScroll : noop}
              onSelect={noop}
              onCommentActivate={noop}
            />
          </div>
        )}
      </div>
      <footer>
        {leading ? (
          <label>
            <ArrowDownToLine size={15} />
            <select aria-label="Jump to section" value="" onChange={(e) => follow.jump(Number(e.target.value))}>
              <option value="" disabled>
                Jump to section
              </option>
              {snapshot.blocks
                .filter((b) => b.kind === 'heading')
                .map((b) => (
                  <option key={b.id} value={b.from}>
                    {b.text.replace(/^#+ /, '')}
                  </option>
                ))}
            </select>
          </label>
        ) : (
          <span role="status">
            {following ? 'Following ' + presenterName : follow.paused ? 'Following paused' : 'Independent view'}
          </span>
        )}
        <span>{mode === 'Rendered' ? 'Read only' : 'Editable'}</span>
      </footer>
    </section>
  );
}

function Demo() {
  const state = useSyncExternalStore(room[0].subscribe, room[0].getSnapshot);
  const [presenter, setPresenter] = useState(0);
  const [automatic, setAutomatic] = useState(true);
  const stage = useMemo(() => new Presentation(presenter, automatic), [presenter, automatic]);
  const [third, setThird] = useState(false);
  const [pointers, setPointers] = useState(true);
  const [split, setSplit] = useState(50);
  const people = state.writers.slice(0, third ? 3 : 2);
  return (
    <main className="demo">
      <header className="demo-title">
        <BrandMark className="brand-mark" title="Recto" motion="still" />
        <h1>Follow presenter</h1>
        <span>Local demo</span>
        <button onClick={() => window.location.reload()} title="Discard demo edits and restore the sample">
          <RotateCcw size={15} />
          Reset demo
        </button>
      </header>
      <div className="controls">
        <label>
          Presenter{' '}
          <select value={presenter} onChange={(e) => setPresenter(Number(e.target.value))}>
            {people.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name} · {w.id ? 'Guest' : 'Host'}
              </option>
            ))}
          </select>
        </label>
        <label>
          Follow mode{' '}
          <select value={automatic ? 'auto' : 'opt-in'} onChange={(e) => setAutomatic(e.target.value === 'auto')}>
            <option value="auto">Automatic</option>
            <option value="opt-in">Click to follow</option>
          </select>
        </label>
        <button
          aria-pressed={third}
          onClick={() => {
            if (presenter === 2) setPresenter(0);
            setThird(!third);
          }}
        >
          <UserPlus size={16} />
          {third ? 'Hide third view' : 'Add third view'}
        </button>
        <button aria-pressed={pointers} onClick={() => setPointers(!pointers)}>
          <MousePointer2 size={16} />
          Pointers
        </button>
        {!third && (
          <label className="split">
            Pane width
            <input type="range" min="32" max="68" value={split} onChange={(e) => setSplit(Number(e.target.value))} />
          </label>
        )}
      </div>
      <div
        className="participants"
        style={{ gridTemplateColumns: third ? 'repeat(3, minmax(0,1fr))' : split + 'fr ' + (100 - split) + 'fr' }}
      >
        {people.map((w) => (
          <Participant
            key={w.id}
            draft={room[w.id]!}
            stage={stage}
            pointers={pointers}
            layout={third ? 'thirds' : String(split)}
          />
        ))}
      </div>
      <p className="hint">
        Scroll, point or type in the presenting pane. Scrolling or editing a follower pauses its view. Edits stay in
        this tab.
      </p>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Demo />);
