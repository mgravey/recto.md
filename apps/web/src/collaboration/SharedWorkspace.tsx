import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { BookOpen, FolderOpen, PanelLeftClose, X } from 'lucide-react';
import { resolveWorkspaceReference, workspacePath, type SourceRange, type WorkspacePath } from '@recto/core';
import { documentStatistics } from '@recto/rendering';
import { remoteCitationKeys } from '@recto/citations';
import { useResolvedCitations } from '../hooks/useResolvedCitations.js';
import { documentBlockAt, DocumentSession } from '@recto/document';
import { defaultSettings, loadSettings, saveSettings, type RectoSettings } from '@recto/settings';
import { BuildInfo } from '../components/BuildInfo.js';
import { PaneErrorBoundary } from '../components/PaneErrorBoundary.js';
import { WorkspaceTree } from '../components/WorkspaceTree.js';
import {
  EditorPanes,
  InspectorPane,
  SourceToggle,
  ViewerToolbar,
  WorkspaceHeader,
  WorkspaceMain,
  WorkspaceSidebar,
  type Inspector,
  type RightMode,
} from '../components/WorkspaceLayout.js';
import { blockProgress } from '../components/scroll-sync.js';
import { PairedPointerStore } from '../hooks/pointer-store.js';
import { ScrollStore, useScrollState } from '../hooks/scroll-store.js';
import { useDocumentFind, lineAt } from '../hooks/useDocumentFind.js';
import { useDocumentStatistics } from '../hooks/useDocumentStatistics.js';
import { useEvent } from '../hooks/useEvent.js';
import { useExport } from '../hooks/useExport.js';
import { usePaneNavigation } from '../hooks/usePaneNavigation.js';
import { usePreviewRender } from '../hooks/usePreviewRender.js';
import { useSystemDark } from '../hooks/useSystemDark.js';
import { CitationsPanel } from '../panels/CitationsPanel.js';
import { ExportPanel } from '../panels/ExportPanel.js';
import { ReadOnlyGitPanel } from '../panels/GitPanel.js';
import { ReadOnlyHistoryPanel } from '../panels/HistoryPanel.js';
import { DisplaySettings } from '../panels/SettingsPanel.js';
import { OfflineSettings } from '../components/OfflineSettings.js';
import { StatisticsPanel } from '../panels/StatisticsPanel.js';
import type { HostDocument } from './Collaboration.js';
import { useSharedEditors } from './SharedEditor.js';
import { SharedPreview } from './SharedPreview.js';
import type { DraftSnapshot, SharedDraft } from './draft.js';
import type { EditorTools } from './editor-tools.js';
import { useSharedImages } from './shared-image-resources.js';
import { useDraftComments } from './useDraftComments.js';
import { DEFAULT_DELAY, PointerMotion } from './pointer-motion.js';
import { formatBytes } from './draft-images.js';
import { byCell } from './table-mapping.js';
import { PresentationProvider, usePresentation } from './Presentation.js';
import './shared-workspace.css';

const empty = [] as const;
interface Props {
  draft: SharedDraft;
  state: DraftSnapshot;
  host: HostDocument | undefined;
  pointers: boolean;
  showChanges: boolean;
  starting: boolean;
  actions: ReactNode;
  changeToggle: ReactNode;
  status: ReactNode;
  children: ReactNode;
  onSave(): void;
}

// Keep the connection controls mounted through the first handshake. In particular,
// a second writer may still have an active verification challenge in this subtree.
export function SharedWorkspace({ starting, children, ...props }: Props) {
  const project = props.host?.project;
  const [inspector, setInspector] = useState<Inspector>();
  const [settings, setSettings] = useState(() => project?.settings ?? defaultSettings());
  const [files, setFiles] = useState(() => !matchMedia('(max-width: 680px)').matches);
  useEffect(() => {
    // On small screens the sidebar overlays the document. Open it only on request.
    const narrow = matchMedia('(max-width: 680px)');
    const adapt = () => setFiles(!narrow.matches);
    narrow.addEventListener('change', adapt);
    return () => narrow.removeEventListener('change', adapt);
  }, []);
  const [notice, setNotice] = useState<string>();
  const reportError = useEvent((error: unknown) => setNotice(error instanceof Error ? error.message : String(error)));
  const ready = useRef(Boolean(project));
  useEffect(() => {
    if (project) return;
    let current = true;
    void loadSettings()
      .then((saved) => {
        if (current && !ready.current) {
          setSettings(saved);
          ready.current = true;
        }
      })
      .catch(() => {
        /* The room can still use in-memory preferences. */
      });
    return () => {
      current = false;
    };
  }, [project]);
  const updateSettings = useEvent((next: RectoSettings, finished = true) => {
    setSettings(next);
    if (!finished) return;
    if (project) project.updateSettings?.(next);
    else if (ready.current) void saveSettings(next).catch(reportError);
  });
  const className = starting
    ? 'together-landing'
    : ['app', 'live-workspace', inspector && 'with-inspector', files ? 'files-open' : 'files-closed']
        .filter(Boolean)
        .join(' ');
  return (
    <div
      className={className}
      style={{ '--files-width': (files ? settings.filesPaneWidth : 0) + 'px' } as CSSProperties}
    >
      <PresentationProvider>
        <div className="room-connections">{children}</div>
        {!starting && (
          <LiveWorkspace
            {...props}
            settings={settings}
            updateSettings={updateSettings}
            inspector={inspector}
            setInspector={setInspector}
            files={files}
            setFiles={setFiles}
            reportError={reportError}
            setNotice={setNotice}
          />
        )}
      </PresentationProvider>
      {notice && (
        <div className="notice" role="status">
          <span>{notice}</span>
          <button aria-label="Dismiss notice" onClick={() => setNotice(undefined)}>
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  );
}

type LiveProps = Omit<Props, 'starting' | 'children'> & {
  settings: RectoSettings;
  updateSettings(next: RectoSettings, finished?: boolean): void;
  inspector: Inspector;
  setInspector(panel: Inspector): void;
  files: boolean;
  setFiles(open: boolean): void;
  reportError(error: unknown): void;
  setNotice(message: string | undefined): void;
};

// The live text, comment and resource adapters feed the same workspace components
// as a project. No editor or renderer receives a handle to the host's folder.
function LiveWorkspace({
  draft,
  state,
  host,
  settings,
  updateSettings,
  files,
  setFiles,
  inspector,
  setInspector,
  pointers,
  showChanges,
  actions,
  changeToggle,
  status,
  onSave,
  setNotice,
  reportError,
}: LiveProps) {
  const project = host?.project;
  const [file, setFile] = useState<WorkspacePath>();
  const [query, setQuery] = useState('');
  const [rightMode, setMode] = useState<RightMode>(project?.rightMode ?? 'preview');
  const [visualSelection, setVisualSelection] = useState<SourceRange>();
  const [selectedRange, setSelection] = useState<SourceRange>();
  const selection = selectedRange ?? { from: 0, to: 0 };
  const [sourceCursorTarget, setSourceCursorTarget] = useState<number>();
  const [sourceSelectionTarget, setSourceSelectionTarget] = useState<SourceRange>();
  const [previewAnchor, setPreviewAnchor] = useState<{ id: string; request: number }>();
  const [pairedPointerEnabled, setPairedPointerEnabled] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [includeCaptions, setIncludeCaptions] = useState(true);
  const tools = useRef<EditorTools>(null);
  const scroll = useMemo(() => new ScrollStore(), []);
  const pointerStore = useMemo(() => new PairedPointerStore(), []);
  const position = useScrollState(scroll);
  const motion = useMemo(() => new PointerMotion(), []);
  useEffect(() => {
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => motion.setDelay(pointers && !reduced.matches ? DEFAULT_DELAY : 0);
    update();
    reduced.addEventListener('change', update);
    return () => {
      reduced.removeEventListener('change', update);
      motion.setDelay(0);
    };
  }, [motion, pointers]);
  const locked = state.paused || state.finished;
  const { sourceHidden } = settings;
  const systemDark = useSystemDark();
  const dark = settings.theme === 'dark' || (settings.theme === 'system' && systemDark);
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  }, [dark]);
  const images = useSharedImages(draft.images);
  const localImages = host?.privateImages ?? empty;
  const displayed = useMemo(() => (localImages.length ? [...images, ...localImages] : images), [images, localImages]);
  const initialSource = host?.source;
  // A new key typed by a guest must never retrieve a private project entry.
  const originalCitations = useMemo(() => {
    if (!initialSource || !project?.citations.length) return [];
    const keys = new Set([
      ...documentStatistics(initialSource).uniqueCitationKeys,
      ...remoteCitationKeys(initialSource),
    ]);
    return project.citations.filter((record) => keys.has(record.key));
  }, [initialSource, project?.citations]);
  const resolved = useResolvedCitations({
    source: state.source,
    local: project?.citations ?? state.citations,
    enabled: Boolean(project && !state.finished && settings.resolveRemoteCitations),
    setNotice,
  });
  const { citations, lookedUp } = resolved;
  useEffect(() => {
    if (project) draft.shareCitations([...originalCitations, ...lookedUp]);
  }, [draft, project, originalCitations, lookedUp]);
  // LF positions match Y.Text and CodeMirror, even for a CRLF project.
  const snapshot = useMemo(
    () =>
      new DocumentSession(
        workspacePath('shared-draft.' + state.extension),
        state.source.replaceAll('\r\n', '\n'),
      ).snapshot(),
    [state.extension, state.source],
  );
  const pauseFollowing = usePresentation(
    draft,
    snapshot,
    scroll,
    state.connected && !locked,
    [rightMode, sourceHidden, settings.viewerA4].join('/'),
  );
  const path = host ? workspacePath(host.path) : snapshot.path;
  const currentLine = useMemo(() => lineAt(snapshot.source, selection.from), [snapshot.source, selection.from]);
  const entries = useMemo(() => project?.entries ?? [{ kind: 'file' as const, path }], [project, path]);
  const paths = useMemo(() => entries.map((entry) => entry.path), [entries]);
  // Give Quarto only the attached resources, never the project listing.
  // Synthetic parents let a chapter use ../figures without revealing its path.
  const figures = useMemo(() => {
    if (!displayed.length || !snapshot.source.includes('fig-')) return { snapshot, paths: empty, exportPaths: empty };
    const depth = Math.max(...displayed.map(({ path }) => path.match(/^(?:\.\.\/)+/)?.[0].length ?? 0)) / 3;
    const path = workspacePath('d/'.repeat(depth) + snapshot.path);
    const attached = (items: typeof displayed) =>
      items.flatMap((item) => {
        try {
          return [resolveWorkspaceReference(path, item.path)];
        } catch {
          return [];
        }
      });
    return { snapshot: { ...snapshot, path }, paths: attached(displayed), exportPaths: attached(images) };
  }, [displayed, images, snapshot]);
  const { rendered, renderedSnapshot, renderedCurrent } = usePreviewRender({
    previewSnapshot: figures.snapshot,
    workspacePaths: figures.paths,
    workspace: undefined,
    citations,
    citationStatuses: resolved.statuses,
    sharedImages: displayed,
    allowRemoteResources: false,
    dark,
    baseSource: undefined,
    reportError,
  });
  const statistics = useDocumentStatistics(snapshot, selection, citations, includeCaptions);
  const exports = useExport({
    snapshot: figures.snapshot,
    workspacePaths: figures.exportPaths,
    workspace: undefined,
    sharedImages: images,
    extraBibliography: resolved.bibtex,
    justified: settings.viewerJustified,
    setNotice,
    onWorkspaceChanged: () => {},
  });
  const setRightMode = useEvent((mode: RightMode) => {
    scroll.set({ origin: 'command', alignment: 'reveal' });
    setMode(mode);
    setVisualSelection(mode === 'visual' ? selectedRange : undefined);
    project?.setRightMode?.(mode);
  });
  const { selectSource, navigateFromRight, selectFromRight, navigateFromSourceScroll, navigateOutline } =
    usePaneNavigation({
      snapshot,
      review: undefined,
      reviewPreviewSnapshot: undefined,
      scroll,
      pointerStore,
      setSelection,
      setSourceCursorTarget,
      setSourceSelectionTarget,
      visual: rightMode === 'visual',
      setVisualSelection,
      setPreviewAnchor,
    });
  const commenting = inspector === 'comments';
  const comments = useDraftComments({
    draft,
    state,
    selection: selectedRange,
    privateThreads: project?.threads ?? empty,
    open: commenting,
    onOpen: () => setInspector('comments'),
    reportError,
    navigate(range) {
      setSelection(range);
      setSourceCursorTarget(undefined);
      setSourceSelectionTarget({ ...range });
      pointerStore.setSelection({ origin: 'source', range });
      if (rightMode === 'visual') tools.current?.select(range, false);
      const block = documentBlockAt(snapshot.blocks, range.from);
      if (block)
        scroll.set({
          origin: 'command',
          alignment: 'reveal',
          progress: blockProgress(range.from, block),
          target: block.id,
        });
    },
  });
  const find = useDocumentFind({
    snapshot,
    scroll,
    select(range) {
      setSelection(range);
      if (rightMode === 'visual') tools.current?.select(range, false);
    },
    setSourceCursorTarget,
    showSource() {
      if (sourceHidden) updateSettings({ ...settings, sourceHidden: false });
    },
  });
  const { openFind } = find;
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (
        !event.defaultPrevented &&
        !event.isComposing &&
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'f' &&
        !(event.target as Element | null)?.closest?.('dialog')
      ) {
        event.preventDefault();
        openFind();
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [openFind]);
  const handleSourceScroll = useEvent((target: string, progress: number) => {
    pauseFollowing();
    navigateFromSourceScroll(target, progress);
  });
  const handleViewerScroll = useEvent((target: string, progress: number) => {
    pauseFollowing();
    setSourceCursorTarget(undefined);
    scroll.set({ origin: 'right', target, progress, alignment: 'center' });
  });
  const editors = useSharedEditors({
    visualPosition: position,
    onVisualScroll: handleViewerScroll,
    draft,
    locked,
    pointers,
    movePointer: motion.move,
    showChanges,
    dependencies: displayed,
    hideSource: sourceHidden,
    visual: rightMode === 'visual',
    visualSelection,
    settings,
    tools,
    onSelection: selectSource,
    sourceProps: {
      value: snapshot.source,
      path,
      workspacePaths: paths,
      blocks: snapshot.blocks,
      citationStatuses: resolved.statuses,
      showTrackChanges: false,
      search: find.search,
      regularExpression: find.regularExpression,
      dark,
      fontFamily: settings.sourceFont,
      fontSize: settings.sourceFontSize,
      activeBlock: position.target,
      scrollTarget: position.origin === 'source' ? undefined : position.target,
      scrollProgress: position.progress,
      scrollAlignment: position.alignment,
      cursorTarget: sourceCursorTarget,
      goToLine: find.goToLine,
      previewSelectionTarget: sourceSelectionTarget,
      // Leave the native selection in Rendered for copying, even with Source open.
      focusOnPreviewSelection: false,
      pointerStore,
      pairedPointerEnabled,
      onScroll: handleSourceScroll,
      onSave,
      onFind: openFind,
      onSelectionComplete(range) {
        setSelection(range);
        comments.completeSelection(range);
      },
    },
  });
  const sourceToggle = (
    <SourceToggle hidden={sourceHidden} onToggle={() => updateSettings({ ...settings, sourceHidden: !sourceHidden })} />
  );
  const toggleInspector = (panel: Inspector) => {
    setInspector(inspector === panel ? undefined : panel);
    if (window.innerWidth <= 680) setFiles(false);
  };
  return (
    <>
      <WorkspaceHeader
        active
        project={
          <button
            className="workspace-button"
            aria-label="Workspace files"
            aria-expanded={files}
            title={project?.name ?? 'Shared draft'}
            onClick={() => {
              if (!files && window.innerWidth <= 680) setInspector(undefined);
              setFiles(!files);
            }}
          >
            <FolderOpen size={16} />
            <span>{project?.name ?? 'Shared draft'}</span>
          </button>
        }
        path={path}
        dirty={!state.saved}
        actions={actions}
        inspector={inspector}
        toggleInspector={toggleInspector}
        history={Boolean(project?.history)}
        git={Boolean(project?.branch)}
        findOpen={find.findOpen}
        toggleFind={() => find.setFindOpen((open) => !open)}
        commentCount={comments.parsed.threads.length}
      />
      {find.findBar}
      {files && (
        <WorkspaceSidebar
          settings={settings}
          outline={rendered?.outline}
          outlineOpen={outlineOpen}
          setOutlineOpen={setOutlineOpen}
          scroll={scroll}
          navigateOutline={(item) => {
            navigateOutline(item);
            if (window.innerWidth <= 680) setFiles(false);
          }}
          updateSettings={updateSettings}
          trailing={
            <button aria-label="Hide files" title="Hide files" onClick={() => setFiles(false)}>
              <PanelLeftClose size={14} />
            </button>
          }
          resizeFilesPane={(width, finished) =>
            updateSettings({ ...settings, filesPaneWidth: Math.round(width) }, finished)
          }
          footer={
            <>
              {(project || citations.length > 0) && (
                <button onClick={() => toggleInspector('citations')} aria-pressed={inspector === 'citations'}>
                  <BookOpen size={15} /> Citations
                </button>
              )}
              <span>{project ? 'Private' : 'Shared document'}</span>
            </>
          }
        >
          <WorkspaceTree
            entries={entries}
            activePath={path}
            gitStatus={project?.gitStatus ?? empty}
            onOpen={(next) => {
              setFile(next);
              setInspector(next === path ? undefined : 'file');
              if (window.innerWidth <= 680) setFiles(false);
            }}
            onCopy={(value) => {
              void navigator.clipboard.writeText(value).catch(reportError);
            }}
          />
        </WorkspaceSidebar>
      )}
      <WorkspaceMain settings={settings}>
        <EditorPanes
          settings={settings}
          sourceToggle={sourceToggle}
          currentLine={currentLine}
          trackChangesToggle={changeToggle}
          source={<PaneErrorBoundary label="Source editor">{editors.source}</PaneErrorBoundary>}
          resizeSourcePane={(sourcePaneRatio, finished) => updateSettings({ ...settings, sourcePaneRatio }, finished)}
          toolbar={
            <ViewerToolbar
              sourceToggle={
                sourceHidden && (
                  <>
                    {sourceToggle}
                    {changeToggle}
                  </>
                )
              }
              rightMode={rightMode}
              settings={settings}
              updateSettings={updateSettings}
              switchRightMode={setRightMode}
              scroll={scroll}
              pairedPointerEnabled={pairedPointerEnabled}
              togglePointer={() => setPairedPointerEnabled(!pairedPointerEnabled)}
              engine={rendered?.engine}
            />
          }
          viewer={
            <PaneErrorBoundary
              label={rightMode === 'visual' ? 'Visual editor' : 'Rendered view'}
              resetKeys={[rightMode]}
            >
              {rightMode === 'visual' ? (
                editors.visual
              ) : (
                <SharedPreview
                  rendered={rendered}
                  renderedSnapshot={renderedSnapshot}
                  current={renderedCurrent}
                  draft={locked ? undefined : draft}
                  pointers={pointers}
                  movePointer={motion.move}
                  tablePointers={byCell}
                  sharedImages={images}
                  images={displayed}
                  settings={settings}
                  position={position}
                  search={find.search}
                  regularExpression={find.regularExpression}
                  comments={comments.parsed}
                  commenting={commenting}
                  privateThreadIds={comments.privateThreadIds}
                  activeCommentId={comments.activeId}
                  onCommentActivate={comments.activate}
                  dark={dark}
                  anchorTarget={previewAnchor}
                  pointerStore={pointerStore}
                  pairedPointerEnabled={pairedPointerEnabled}
                  onSelect={(range) => {
                    selectFromRight(range);
                    comments.completeSelection(range, true);
                  }}
                  onScroll={handleViewerScroll}
                />
              )}
            </PaneErrorBoundary>
          }
        />
      </WorkspaceMain>
      {inspector && (
        <InspectorPane inspector={inspector} onClose={() => setInspector(undefined)}>
          {comments.panel}
          {inspector === 'settings' && (
            <div className="inspector-body">
              <DisplaySettings settings={settings} onChange={updateSettings} />
              <OfflineSettings />
            </div>
          )}
          {inspector === 'export' && (
            <ExportPanel
              sharing
              disabled={false}
              progress={exports.progress}
              busy={exports.busy}
              onExport={exports.exportDocument}
              onCancel={exports.cancel}
            />
          )}
          {inspector === 'statistics' && (
            <StatisticsPanel
              document={statistics?.document}
              selection={statistics?.selection}
              includeCaptions={includeCaptions}
              pending={!statistics}
              onIncludeCaptionsChange={setIncludeCaptions}
              onNavigate={(section) => navigateFromRight(section.blockId, section.from)}
            />
          )}
          {inspector === 'citations' && <CitationsPanel records={citations} query={query} setQuery={setQuery} />}
          {project && inspector === 'git' && (
            <ReadOnlyGitPanel
              status={project.gitStatus}
              currentBranch={project.branch}
              history={project.gitHistory ?? empty}
            />
          )}
          {project && inspector === 'history' && <ReadOnlyHistoryPanel tree={project.history} />}
          {project && inspector === 'file' && file && <PrivateFile key={file} project={project} path={file} />}
        </InspectorPane>
      )}
      <footer className="status-bar">
        {status}
        {resolved.failedCount > 0 && <button onClick={resolved.retryFailed}>Retry citation lookup</button>}
        {localImages.length > 0 && (
          <span>
            {localImages.length} private {localImages.length === 1 ? 'image' : 'images'}
          </span>
        )}
        {images.length > 0 && (
          <span>
            {images.length} {host ? 'selected' : 'received'} {images.length === 1 ? 'image' : 'images'} ·{' '}
            {formatBytes(draft.images.transferBytes)}
          </span>
        )}
        <span className="spacer" />
        <button
          aria-label="Open document statistics"
          title="Open document statistics"
          onClick={() => setInspector('statistics')}
        >
          {statistics ? statistics.document.textOnly.words.toLocaleString() + ' words' : 'Counting…'}
        </button>
        <BuildInfo />
      </footer>
    </>
  );
}

function PrivateFile({ project, path }: { project: NonNullable<HostDocument['project']>; path: WorkspacePath }) {
  const [text, setText] = useState('Loading…');
  useEffect(() => {
    const controller = new AbortController();
    void project.workspace
      .readFile(path, { signal: controller.signal })
      .then((content) => {
        if (!controller.signal.aborted) setText(content);
      })
      .catch(() => {
        if (!controller.signal.aborted) setText('Could not open this file.');
      });
    return () => controller.abort();
  }, [project, path]);
  return (
    <div className="inspector-body shared-private">
      <strong>{path}</strong>
      <p>Private · Read only</p>
      <pre>{text}</pre>
    </div>
  );
}
