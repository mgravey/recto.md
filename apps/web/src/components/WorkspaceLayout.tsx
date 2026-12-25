import { Suspense, useRef, type CSSProperties, type ReactNode } from 'react';
import {
  AlignJustify,
  BarChart3,
  CircleDot,
  Columns2,
  Download,
  ExternalLink,
  FileCode2,
  GitBranch,
  GitFork,
  ListTree,
  MessageSquare,
  MousePointer2,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  Search,
  Settings2,
} from 'lucide-react';
import type { RectoSettings } from '@recto/settings';
import type { DocumentOutlineItem } from '@recto/rendering';
import { useScrollState, type ScrollStore, type ScrollState } from '../hooks/scroll-store.js';
import { BrandMark } from './BrandMark.js';
import { DocumentOutline } from './DocumentOutline.js';
import { PaneResizer } from './PaneResizer.js';
import { PaneErrorBoundary } from './PaneErrorBoundary.js';

export type Inspector =
  'statistics' | 'history' | 'git' | 'review' | 'comments' | 'citations' | 'export' | 'settings' | 'file' | undefined;
export type RightMode = 'visual' | 'preview';
type Resize = (value: number, finished: boolean) => void;

/** Re-renders only its pane when the shared scroll position changes, instead of the whole app. */
export function ScrollBound({ store, render }: { store: ScrollStore; render(position: ScrollState): ReactNode }) {
  return <>{render(useScrollState(store))}</>;
}

export function WorkspaceHeader({
  active,
  project,
  path,
  dirty,
  actions,
  inspector,
  toggleInspector,
  findOpen,
  toggleFind,
  commentCount,
  history = true,
  git = true,
}: {
  active: boolean;
  project: ReactNode;
  path: string | undefined;
  dirty: boolean;
  actions: ReactNode;
  inspector: Inspector;
  toggleInspector(panel: NonNullable<Inspector>): void;
  findOpen: boolean;
  toggleFind(): void;
  commentCount: number;
  history?: boolean;
  git?: boolean;
}) {
  const inspectorToggle = (panel: Exclude<Inspector, undefined>, label: string, icon: ReactNode) => (
    <button
      onClick={() => toggleInspector(panel)}
      className={inspector === panel ? 'selected' : ''}
      title={label}
      aria-label={label}
      aria-pressed={inspector === panel}
    >
      {icon}
    </button>
  );

  return (
    <header className="topbar">
      <BrandMark className="brand-mark" title="Recto" motion={active ? 'loop' : 'still'} />
      {project}
      <div className="document-title">
        <FileCode2 size={16} />
        <span>{path ?? 'Open a Markdown or QMD file'}</span>
        {dirty && <CircleDot size={13} aria-label="Unsaved" />}
      </div>
      <div className="top-actions">
        {actions}
        <button onClick={toggleFind} title="Find (Ctrl/Cmd+F)" aria-label="Find" aria-expanded={findOpen}>
          <Search size={17} />
        </button>
        {inspectorToggle(
          'comments',
          commentCount ? `Comments (${commentCount})` : 'Comments',
          <>
            <MessageSquare size={17} />
            {commentCount ? <small>{commentCount}</small> : null}
          </>,
        )}
        {history && inspectorToggle('history', 'History', <GitFork size={17} />)}
        {git && inspectorToggle('git', 'Git', <GitBranch size={17} />)}
        {inspectorToggle('export', 'Export', <Download size={17} />)}
        {inspectorToggle('statistics', 'Statistics', <BarChart3 size={17} />)}
        {inspectorToggle('settings', 'Settings', <Settings2 size={17} />)}
      </div>
    </header>
  );
}

export function InspectorPane({
  inspector,
  onClose,
  children,
}: {
  inspector: NonNullable<Inspector>;
  onClose(): void;
  children: ReactNode;
}) {
  return (
    <aside className="inspector" aria-label={panelTitle(inspector)}>
      <div className="inspector-head">
        <strong>{panelTitle(inspector)}</strong>
        <button onClick={onClose} title="Close panel" aria-label={`Close ${panelTitle(inspector)} panel`}>
          <PanelRight size={16} />
        </button>
      </div>
      <PaneErrorBoundary label={`${panelTitle(inspector)} panel`} resetKeys={[inspector]}>
        <Suspense fallback={null}>{children}</Suspense>
      </PaneErrorBoundary>
    </aside>
  );
}
function panelTitle(panel: Exclude<Inspector, undefined>): string {
  return {
    file: 'Project file',
    statistics: 'Statistics',
    history: 'History',
    git: 'Local Git',
    review: 'Track Changes',
    comments: 'Comments',
    citations: 'Citations',
    export: 'Export',
    settings: 'Settings',
  }[panel];
}

export function WorkspaceSidebar({
  settings,
  actions,
  trailing,
  outline,
  outlineOpen,
  setOutlineOpen,
  scroll,
  navigateOutline,
  updateSettings,
  resizeFilesPane,
  footer,
  children,
}: {
  settings: RectoSettings;
  actions?: ReactNode;
  trailing?: ReactNode;
  outline: readonly DocumentOutlineItem[] | undefined;
  outlineOpen: boolean;
  setOutlineOpen(open: boolean): void;
  scroll: ScrollStore;
  navigateOutline(item: DocumentOutlineItem): void;
  updateSettings(next: RectoSettings): void;
  resizeFilesPane: Resize;
  footer: ReactNode;
  children: ReactNode;
}) {
  return (
    <aside className="files-panel">
      <div className="panel-heading">
        <span>Workspace</span>
        <div className="panel-heading-actions">
          {actions}
          <button
            className={outlineOpen ? 'selected' : ''}
            disabled={!outline?.length}
            onClick={() => setOutlineOpen(!outlineOpen)}
            title="Document outline"
            aria-label="Document outline"
            aria-expanded={outlineOpen}
          >
            <ListTree size={14} />
          </button>

          {trailing}
        </div>
      </div>
      {outlineOpen && (
        <ScrollBound
          store={scroll}
          render={(position) => (
            <DocumentOutline
              items={outline ?? []}
              activeBlock={position.target}
              maxLevel={settings.outlineDepth}
              showFigures={settings.outlineShowFigures}
              showTables={settings.outlineShowTables}
              onSelect={navigateOutline}
              onMaxLevelChange={(outlineDepth) => updateSettings({ ...settings, outlineDepth })}
              onShowFiguresChange={(outlineShowFigures) => updateSettings({ ...settings, outlineShowFigures })}
              onShowTablesChange={(outlineShowTables) => updateSettings({ ...settings, outlineShowTables })}
              onClose={() => setOutlineOpen(false)}
            />
          )}
        />
      )}

      {children}
      <div className="side-footer">{footer}</div>
      <PaneResizer
        className="files-resizer"
        label="Resize workspace tree"
        value={settings.filesPaneWidth}
        min={180}
        max={420}
        keyboardStep={12}
        onChange={resizeFilesPane}
      />
    </aside>
  );
}

export function WorkspaceMain({
  settings,
  detached = false,
  children,
}: {
  settings: RectoSettings;
  detached?: boolean;
  children: ReactNode;
}) {
  return (
    <main
      className={`workspace ${detached ? 'viewer-detached' : settings.sourceHidden ? 'source-hidden' : ''}`}
      style={{ '--source-width': `${settings.sourcePaneRatio * 100}%` } as CSSProperties}
    >
      {children}
    </main>
  );
}

export function SourceToggle({ hidden, onToggle }: { hidden: boolean; onToggle(): void }) {
  return (
    <button
      className="viewer-option"
      title={hidden ? 'Show source' : 'Hide source'}
      aria-label={hidden ? 'Show source' : 'Hide source'}
      onClick={onToggle}
    >
      {hidden ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
    </button>
  );
}
export function ViewerToolbar({
  sourceToggle,
  rightMode,
  locked = false,
  settings,
  updateSettings,
  switchRightMode,
  scroll,
  pairedPointerEnabled,
  togglePointer,
  trackChangesToggle,
  agent,
  engine,
  detached = false,
  onDetach,
}: {
  sourceToggle?: ReactNode;
  rightMode: RightMode;
  locked?: boolean;
  settings: RectoSettings;
  updateSettings(settings: RectoSettings): void;
  switchRightMode(mode: RightMode): void;
  scroll: ScrollStore;
  pairedPointerEnabled: boolean;
  togglePointer(): void;
  trackChangesToggle?: ReactNode;
  agent?: ReactNode;
  engine: string | undefined;
  detached?: boolean;
  onDetach?: () => void;
}) {
  const rendered = rightMode === 'preview' || locked;
  return (
    <div className="pane-title viewer-toolbar">
      {sourceToggle}
      <div className="segmented" role="group" aria-label="Viewer mode">
        <button
          disabled={locked}
          className={!rendered ? 'active' : ''}
          aria-pressed={!rendered}
          onClick={() => switchRightMode('visual')}
        >
          Visual
        </button>
        <button className={rendered ? 'active' : ''} aria-pressed={rendered} onClick={() => switchRightMode('preview')}>
          Rendered
        </button>
      </div>
      {rendered && (
        <button
          className={settings.viewerA4 ? 'viewer-option paper-toggle active' : 'viewer-option paper-toggle'}
          onClick={() => {
            scroll.set({ origin: 'command' });
            updateSettings({ ...settings, viewerA4: !settings.viewerA4 });
          }}
          title={settings.viewerA4 ? 'Return to continuous view' : 'Show A4 paper view'}
          aria-label="A4 paper view"
          aria-pressed={settings.viewerA4}
        >
          A4
        </button>
      )}
      <button
        className={settings.viewerJustified ? 'viewer-option active' : 'viewer-option'}
        onClick={() => updateSettings({ ...settings, viewerJustified: !settings.viewerJustified })}
        title="Justify viewer text"
        aria-label="Justify viewer text"
        aria-pressed={settings.viewerJustified}
      >
        <AlignJustify size={14} />
      </button>
      {rendered && (
        <button
          className={pairedPointerEnabled ? 'viewer-option active' : 'viewer-option'}
          onClick={togglePointer}
          title={pairedPointerEnabled ? 'Hide paired double pointer' : 'Show paired double pointer'}
          aria-label="Toggle paired double pointer"
          aria-pressed={pairedPointerEnabled}
        >
          <MousePointer2 size={14} />
        </button>
      )}
      {rendered && trackChangesToggle}
      <span className="spacer" />
      {agent}
      {settings.viewerA4 && rendered ? (
        <div className="segmented paper-zoom" role="group" aria-label="A4 zoom">
          <button
            aria-label="Zoom out"
            disabled={settings.viewerA4Zoom <= 50}
            onClick={() => updateSettings({ ...settings, viewerA4Zoom: settings.viewerA4Zoom - 10 })}
          >
            −
          </button>
          <button
            aria-label="Reset A4 zoom"
            title="Reset A4 zoom to fit the page width"
            onClick={() => updateSettings({ ...settings, viewerA4Zoom: 100 })}
          >
            {settings.viewerA4Zoom}%
          </button>
          <button
            aria-label="Zoom in"
            disabled={settings.viewerA4Zoom >= 200}
            onClick={() => updateSettings({ ...settings, viewerA4Zoom: settings.viewerA4Zoom + 10 })}
          >
            +
          </button>
        </div>
      ) : (
        <span className="viewer-scale">
          {Math.round((settings.viewerFontSize / 17) * 100)}% view · {engine ?? 'source model'}
        </span>
      )}
      {onDetach && (
        <button
          className="viewer-option"
          onClick={onDetach}
          title={detached ? 'Return viewer to the main window' : 'Detach viewer to another window'}
          aria-label={detached ? 'Reattach viewer' : 'Detach viewer'}
        >
          {detached ? <Columns2 size={15} /> : <ExternalLink size={15} />}
        </button>
      )}
    </div>
  );
}

export function viewerWidthStyle(settings: RectoSettings): CSSProperties {
  return { '--viewer-max-width': viewerMaxWidth(settings.viewerWidth) } as CSSProperties;
}
// The default measure (47.059em ≈ 800px at 17px) scales with the viewer font size.
function viewerMaxWidth(percent: number): string {
  return percent === 0 ? 'none' : `${((47.059 * percent) / 100).toFixed(3)}em`;
}

export function EditorPanes({
  settings,
  detached = false,
  sourceToggle,
  sourceLabel = 'Source',
  trackChangesToggle,
  sourceActions,
  currentLine,
  source,
  toolbar,
  viewer,
  resizeSourcePane,
}: {
  settings: RectoSettings;
  detached?: boolean;
  sourceToggle: ReactNode;
  sourceLabel?: string;
  trackChangesToggle?: ReactNode;
  sourceActions?: ReactNode;
  currentLine: number;
  source: ReactNode;
  toolbar: ReactNode;
  viewer: ReactNode;
  resizeSourcePane: Resize;
}) {
  const sourceHidden = settings.sourceHidden && !detached;
  const sourcePane = useRef<HTMLElement>(null);
  return (
    <>
      <section className="pane source-pane" hidden={sourceHidden} ref={sourcePane}>
        <div className="pane-title">
          {!detached && sourceToggle}
          <span>{sourceLabel}</span>
          {trackChangesToggle}
          <span className="spacer" />
          {sourceActions}
          <span>
            {settings.sourceFontSize}px · Ln {currentLine}
          </span>
        </div>
        {source}
      </section>
      {!detached && (
        <>
          {!sourceHidden && (
            <PaneResizer
              label="Resize source and viewer panes"
              value={settings.sourcePaneRatio}
              min={0.25}
              max={0.75}
              keyboardStep={0.02}
              pixelsPerUnit={() => sourcePane.current?.parentElement?.clientWidth ?? 1}
              onChange={resizeSourcePane}
            />
          )}
          <section className="pane right-pane">
            {toolbar}
            <div className="right-scroll" style={viewerWidthStyle(settings)}>
              {viewer}
            </div>
          </section>
        </>
      )}
    </>
  );
}
