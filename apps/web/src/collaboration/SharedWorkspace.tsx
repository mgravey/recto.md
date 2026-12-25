import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  AlignJustify,
  BarChart3,
  Bold,
  BookOpen,
  Braces,
  CircleDot,
  Code,
  Download,
  FileCode2,
  FolderOpen,
  GitBranch,
  GitFork,
  Heading2,
  Italic,
  List,
  ListTree,
  MessageSquare,
  Minus,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  Plus,
  Quote,
  Redo2,
  Search,
  Settings2,
  Sigma,
  Undo2,
} from 'lucide-react';
import { workspacePath, type SourceRange, type WorkspacePath } from '@recto/core';
import { DocumentSession } from '@recto/document';
import type { UndoTree } from '@recto/history';
import { defaultSettings } from '@recto/settings';
import { BrandMark } from '../components/BrandMark.js';
import { fontStack } from '../components/dom-utils.js';
import { PaneErrorBoundary } from '../components/PaneErrorBoundary.js';
import { PaneResizer } from '../components/PaneResizer.js';
import { WorkspaceTree } from '../components/WorkspaceTree.js';
import { useDocumentStatistics } from '../hooks/useDocumentStatistics.js';
import { useExport } from '../hooks/useExport.js';
import { CitationsPanel } from '../panels/CitationsPanel.js';
import { ExportPanel } from '../panels/ExportPanel.js';
import { StatisticsPanel } from '../panels/StatisticsPanel.js';
import type { HostDocument } from './Collaboration.js';
import { PrivateComments, SharedComments } from './SharedComments.js';
import { SharedEditor } from './SharedEditor.js';
import { SharedPreview } from './SharedPreview.js';
import type { DraftSnapshot, SharedDraft } from './draft.js';
import type { EditorTools, Format } from './editor-tools.js';
import { useSharedImages } from './shared-image-resources.js';
import './shared-workspace.css';

const empty = [] as const;
const formats = [
  ['bold', 'Bold', Bold],
  ['italic', 'Italic', Italic],
  ['code', 'Inline code', Code],
  ['heading', 'Heading', Heading2],
  ['bullet', 'Bullet list', List],
  ['quote', 'Block quote', Quote],
  ['inline', 'Inline equation', Sigma],
  ['display', 'Display equation', Braces],
] as const;
type Panel =
  | 'Comments'
  | 'Statistics'
  | 'Export'
  | 'Settings'
  | 'Citations'
  | 'Project file'
  | 'Document outline'
  | 'Git'
  | 'History'
  | 'Project comments';
type Pane = { mode: 'source' | 'visual' | 'preview'; anchor?: number };
interface Props {
  draft: SharedDraft;
  state: DraftSnapshot;
  host: HostDocument | undefined;
  pointers: boolean;
  showChanges: boolean;
  starting: boolean;
  actions: ReactNode;
  switches: ReactNode;
  status: ReactNode;
  children: ReactNode;
}

// The room owns the live source. Only explicit host actions can read the local project.
// Keep both editors mounted as inspectors, pane widths and selection controls change.
export function SharedWorkspace({
  draft,
  state,
  host,
  pointers,
  showChanges,
  starting,
  actions,
  switches,
  status,
  children,
}: Props) {
  const project = host?.project;
  const [preferences, setPreferences] = useState(() => project?.settings ?? defaultSettings());
  const [files, setFiles] = useState(() => Boolean(project && window.innerWidth > 1100));
  const [panel, setPanel] = useState<Panel>();
  const [file, setFile] = useState<WorkspacePath>();
  const [query, setQuery] = useState('');
  const [pane, setPane] = useState<Pane>({ mode: 'visual' });
  const [selection, setSelection] = useState({ from: 0, to: 0 });
  const [line, setLine] = useState(1);
  const [includeCaptions, setIncludeCaptions] = useState(true);
  const [notice, setNotice] = useState<string>();
  const tools = useRef<EditorTools>(null);
  const panes = useRef<HTMLDivElement>(null);
  const locked = state.paused || state.finished;
  const images = useSharedImages(draft.images);
  const localImages = host?.privateImages ?? empty;
  const displayed = useMemo(() => (localImages.length ? [...images, ...localImages] : images), [images, localImages]);
  // Parse long manuscripts after typing settles. Opening the outline or exporting
  // always uses the current text, even during a burst of remote edits.
  const [settled, setSettled] = useState(state.source);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(state.source), 160);
    return () => window.clearTimeout(timer);
  }, [state.source]);
  const source = panel === 'Export' || panel === 'Document outline' || panel === 'Statistics' ? state.source : settled;
  const normalized = useMemo(() => source.replaceAll('\r\n', '\n'), [source]);
  const snapshot = useMemo(
    () =>
      starting
        ? undefined
        : new DocumentSession(workspacePath('shared-draft.' + state.extension), normalized).snapshot(),
    [normalized, state.extension, starting],
  );
  const statistics = useDocumentStatistics(snapshot, selection, project?.citations ?? empty, includeCaptions);
  const exports = useExport({
    snapshot,
    workspace: undefined,
    sharedImages: images,
    justified: preferences.viewerJustified,
    setNotice,
    onWorkspaceChanged: () => {},
  });
  const showPanel = (next: Panel | undefined) => {
    if (window.innerWidth <= 1100) setFiles(false);
    setPanel(next);
  };
  const toggle = (next: Panel) => showPanel(next === panel ? undefined : next);
  const select = (range: SourceRange) => {
    if (preferences.sourceHidden && pane.mode === 'preview') setPane({ mode: 'visual', anchor: range.from });
    tools.current?.select(range);
    if (window.innerWidth <= 1100) setPanel(undefined);
  };
  const split = pane.mode !== 'source' && !preferences.sourceHidden;
  const hidden = pane.mode !== 'source' && preferences.sourceHidden;
  const format = (command: Format) => tools.current?.format(command);
  const change = (patch: Partial<typeof preferences>) => setPreferences((old) => ({ ...old, ...patch }));
  const zoom = (step: number) =>
    change({ viewerFontSize: Math.min(32, Math.max(11, preferences.viewerFontSize + step)) });
  const icon = (name: Panel, children: ReactNode) => (
    <button
      className={panel === name ? 'selected' : ''}
      title={name}
      aria-label={name}
      aria-pressed={panel === name}
      onClick={() => toggle(name)}
    >
      {children}
    </button>
  );
  const sourceToggle = (
    <button
      className="viewer-option"
      title={hidden ? 'Show source' : 'Hide source'}
      aria-label={hidden ? 'Show source' : 'Hide source'}
      onClick={() => {
        if (pane.mode === 'source') setPane({ mode: 'visual' });
        change({ sourceHidden: !hidden });
      }}
    >
      {hidden ? <PanelLeftOpen /> : <PanelLeftClose />}
    </button>
  );
  const viewerModes = (
    <div className="segmented" role="group" aria-label="Viewer mode">
      <button
        className={pane.mode === 'visual' ? 'active' : ''}
        aria-pressed={pane.mode === 'visual'}
        title="Edit formatted Markdown"
        onClick={() => setPane({ mode: pane.mode === 'visual' ? 'source' : 'visual' })}
      >
        Visual
      </button>
      <button
        className={pane.mode === 'preview' ? 'active' : ''}
        aria-pressed={pane.mode === 'preview'}
        aria-label="Preview"
        title="Rendered preview"
        onClick={() => setPane({ mode: pane.mode === 'preview' ? 'visual' : 'preview' })}
      >
        Rendered
      </button>
    </div>
  );
  const inactive = locked || (hidden && pane.mode === 'preview');
  return (
    <>
      {!starting && (
        <header className="topbar shared-topbar">
          <BrandMark className="brand-mark" title="Recto" motion="still" />
          {project && (
            <button
              className="workspace-button"
              aria-label="Workspace files"
              title={project.name}
              aria-expanded={files}
              onClick={() => {
                setFiles(!files);
                if (window.innerWidth <= 1100) setPanel(undefined);
              }}
            >
              <FolderOpen />
              <span>{project.name}</span>
            </button>
          )}
          <div className="document-title">
            <FileCode2 />
            <span title={host?.path}>{host?.path ?? 'Shared draft.' + state.extension}</span>
            {!state.saved && <CircleDot aria-label="Unsaved" />}
          </div>
          <div className="top-actions">
            <button
              title="Find (Ctrl/Cmd+F)"
              aria-label="Find"
              onClick={() => {
                if (hidden && pane.mode === 'preview') change({ sourceHidden: false });
                tools.current?.find();
              }}
            >
              <Search />
            </button>
            {icon('Document outline', <ListTree />)}
            {icon(
              'Comments',
              <>
                <MessageSquare />
                {state.comments.length > 0 && <small>{state.comments.length}</small>}
              </>,
            )}
            {project?.history && icon('History', <GitFork />)}
            {project?.branch && icon('Git', <GitBranch />)}
            {icon('Export', <Download />)}
            {icon('Statistics', <BarChart3 />)}
            {icon('Settings', <Settings2 />)}
          </div>
          <div className="shared-actions">{actions}</div>
        </header>
      )}
      {!starting && (
        <div className="shared-tools" role="group" aria-label="Writing tools">
          <button
            title="Undo my last edit"
            aria-label="Undo"
            disabled={locked}
            onClick={() => tools.current?.undo(false)}
          >
            <Undo2 />
          </button>
          <button title="Redo my edit" aria-label="Redo" disabled={locked} onClick={() => tools.current?.undo(true)}>
            <Redo2 />
          </button>
          <i />
          {formats.map(([command, label, Icon]) => (
            <button key={command} title={label} aria-label={label} disabled={inactive} onClick={() => format(command)}>
              <Icon />
              {command === 'inline' ? 'Equation' : command === 'display' ? 'Display' : null}
            </button>
          ))}
          <i />
          <button onClick={() => showPanel('Comments')} aria-label="Comment on selection" title="Comment on selection">
            <MessageSquare />
            Comment
          </button>
          <span className="spacer" />
          {switches}
        </div>
      )}
      {children}
      {!starting && (
        <div
          className="shared-work"
          style={
            {
              '--files-width': preferences.filesPaneWidth + 'px',
              '--shared-ratio': preferences.sourcePaneRatio * 100 + '%',
              '--viewer-size': preferences.viewerFontSize + 'px',
              '--viewer-font': fontStack(preferences.viewerFont),
              '--source-size': preferences.sourceFontSize + 'px',
              '--source-font': fontStack(preferences.sourceFont),
              '--viewer-leading': preferences.viewerLineHeight || 1.72,
              '--viewer-align': preferences.viewerJustified ? 'justify' : 'start',
            } as CSSProperties
          }
        >
          {project && files && (
            <aside className="files-panel">
              <div className="panel-heading">
                <span>Files</span>
                <div className="panel-heading-actions">
                  <button title="Hide files" aria-label="Hide files" onClick={() => setFiles(false)}>
                    <PanelLeftClose />
                  </button>
                </div>
              </div>
              <WorkspaceTree
                entries={project.entries}
                activePath={workspacePath(host.path)}
                gitStatus={project.gitStatus}
                onOpen={(path) => {
                  if (path !== host.path) {
                    setFile(path);
                    setPanel('Project file');
                  } else setPanel(undefined);
                  if (window.innerWidth <= 1100) setFiles(false);
                }}
                onCopy={(path) =>
                  void navigator.clipboard.writeText(path).catch(() => setNotice('Clipboard unavailable.'))
                }
              />
              <div className="side-footer">
                <button onClick={() => toggle('Citations')} aria-pressed={panel === 'Citations'}>
                  <BookOpen />
                  Citations
                </button>
                <span>Private</span>
              </div>
              <PaneResizer
                className="files-resizer"
                label="Resize workspace tree"
                value={preferences.filesPaneWidth}
                min={180}
                max={420}
                keyboardStep={12}
                onChange={(filesPaneWidth) => change({ filesPaneWidth })}
              />
            </aside>
          )}
          <div ref={panes} className={'together-panes' + (split ? ' split' : '') + (hidden ? ' only-right' : '')}>
            {!hidden && (
              <div className="pane-title shared-source-head">
                {sourceToggle}Source
                <span className="spacer" />
                {pane.mode === 'source' && viewerModes}
                <span>Ln {line}</span>
              </div>
            )}
            {split && (
              <PaneResizer
                label="Resize source and viewer panes"
                value={preferences.sourcePaneRatio}
                min={0.25}
                max={0.75}
                keyboardStep={0.02}
                pixelsPerUnit={() => panes.current?.clientWidth ?? 1}
                onChange={(sourcePaneRatio) => change({ sourcePaneRatio })}
              />
            )}
            {pane.mode !== 'source' && (
              <div className="pane-title viewer-toolbar shared-view-head">
                {hidden && sourceToggle}
                {viewerModes}
                <span className="spacer" />
                <button
                  className={preferences.viewerJustified ? 'viewer-option active' : 'viewer-option'}
                  title="Justify viewer text"
                  aria-label="Justify viewer text"
                  aria-pressed={preferences.viewerJustified}
                  onClick={() => change({ viewerJustified: !preferences.viewerJustified })}
                >
                  <AlignJustify />
                </button>
                <button
                  className="viewer-option"
                  title="Decrease viewer size"
                  aria-label="Decrease viewer size"
                  onClick={() => zoom(-1)}
                >
                  <Minus />
                </button>
                <span>{Math.round((preferences.viewerFontSize * 100) / 17)}%</span>
                <button
                  className="viewer-option"
                  title="Increase viewer size"
                  aria-label="Increase viewer size"
                  onClick={() => zoom(1)}
                >
                  <Plus />
                </button>
              </div>
            )}
            <SharedEditor
              draft={draft}
              pointers={pointers}
              showChanges={showChanges}
              locked={locked}
              tools={tools}
              dependencies={displayed}
              hideSource={hidden}
              visual={pane.mode === 'visual'}
              visualAnchor={pane.anchor}
              onSelection={(range, line) => {
                setSelection(range);
                setLine(line);
              }}
            />
            {pane.mode === 'preview' && (
              <PaneErrorBoundary label="Shared preview">
                <SharedPreview
                  source={state.source}
                  extension={state.extension}
                  images={displayed}
                  citations={project?.citations}
                  onRange={(range) => tools.current?.select(range, false)}
                  onEdit={locked ? undefined : (anchor) => setPane({ mode: 'visual', anchor })}
                />
              </PaneErrorBoundary>
            )}
          </div>
          <aside className="inspector" hidden={!panel} aria-label={panel}>
            <div className="inspector-head">
              <strong>{panel}</strong>
              <button title="Close panel" aria-label={'Close ' + panel + ' panel'} onClick={() => setPanel(undefined)}>
                <PanelRight />
              </button>
            </div>
            <div hidden={panel !== 'Comments'} className="shared-comment-slot">
              <SharedComments
                open={panel === 'Comments'}
                draft={draft}
                state={state}
                selection={selection}
                navigate={select}
                onOpenPrivate={project?.threads?.length ? () => showPanel('Project comments') : undefined}
              />
            </div>
            {project?.threads && panel === 'Project comments' && (
              <PrivateComments threads={project.threads} onBack={() => showPanel('Comments')} />
            )}
            {panel === 'Statistics' && (
              <StatisticsPanel
                document={statistics?.document}
                selection={statistics?.selection}
                includeCaptions={includeCaptions}
                pending={!statistics}
                onIncludeCaptionsChange={setIncludeCaptions}
                onNavigate={(section) => select({ from: section.from, to: section.from })}
              />
            )}
            {panel === 'Export' && (
              <ExportPanel
                sharing
                disabled={false}
                progress={exports.progress}
                busy={exports.busy}
                onExport={exports.exportDocument}
                onCancel={exports.cancel}
              />
            )}
            {panel === 'Settings' && (
              <div className="inspector-body">
                <p>Display settings for this session</p>
                {(['source', 'viewer'] as const).map((key) => (
                  <fieldset key={key} className="shared-type">
                    <legend>{key === 'source' ? 'Source' : 'Viewer'}</legend>
                    <label>
                      Font
                      <select
                        value={preferences[`${key}Font`]}
                        onChange={(e) => change({ [`${key}Font`]: e.target.value })}
                      >
                        <option value="mono">Monospace</option>
                        <option value="serif">Serif</option>
                        <option value="sans">Sans serif</option>
                      </select>
                    </label>
                    <label>
                      Size{' '}
                      <input
                        type="range"
                        min="11"
                        max="32"
                        value={preferences[`${key}FontSize`]}
                        onChange={(e) => change({ [`${key}FontSize`]: Number(e.target.value) })}
                      />
                      {preferences[`${key}FontSize`]} px
                    </label>
                  </fieldset>
                ))}
              </div>
            )}
            {panel === 'Document outline' && (
              <div className="inspector-body shared-outline">
                {snapshot?.blocks.some((block) => block.kind === 'heading') ? (
                  snapshot.blocks.map(
                    (block) =>
                      block.kind === 'heading' && (
                        <button
                          key={block.id}
                          style={{ paddingInlineStart: 8 + (block.level ?? 1) * 10 }}
                          onClick={() => select({ from: block.from, to: block.from })}
                        >
                          {block.text.trim().replace(/^#+\s*/, '')}
                        </button>
                      ),
                  )
                ) : (
                  <p>Add a heading to start the outline.</p>
                )}
              </div>
            )}
            {project && panel === 'Citations' && (
              <CitationsPanel records={project.citations} query={query} setQuery={setQuery} />
            )}
            {project?.history && panel === 'History' && <PrivateHistory tree={project.history} />}
            {project && panel === 'Git' && (
              <div className="inspector-body">
                <strong>{project.branch}</strong>
                <p>Project status when sharing began. Finish writing together to commit or switch branches.</p>
                {project.gitStatus
                  .filter((item) => item.state !== 'unmodified')
                  .map((item) => (
                    <p key={item.path}>
                      {item.state} · {item.path}
                    </p>
                  ))}
              </div>
            )}
            {project && panel === 'Project file' && file && <PrivateFile key={file} project={project} path={file} />}
          </aside>
        </div>
      )}
      {!starting && (
        <footer className="together-info">
          {status}
          {localImages.length > 0 && (
            <span title={localImages.map((image) => image.path).join('\n')}>
              {localImages.length} private {localImages.length === 1 ? 'image' : 'images'}
            </span>
          )}
          {images.length > 0 && (
            <span>
              {images.length} shared {images.length === 1 ? 'image' : 'images'}
            </span>
          )}
          <button className="device-manager" onClick={() => toggle('Statistics')}>
            {statistics ? statistics.document.textOnly.words.toLocaleString() + ' words' : 'Counting…'}
          </button>
          {notice && (
            <button className="device-manager" onClick={() => setNotice(undefined)}>
              {notice} ×
            </button>
          )}
        </footer>
      )}
    </>
  );
}

function PrivateHistory({ tree }: { tree: UndoTree }) {
  const [selected, setSelected] = useState<string>();
  const versions = tree.allNodes.slice().reverse();
  // A new save can prune an old checkpoint while this panel is open.
  const id = versions.find((node) => node.id === selected)?.id ?? tree.currentId;
  const text = useMemo(() => tree.textAt(id), [tree, id]);
  return (
    <div className="inspector-body shared-private">
      <p>Private · Finish sharing to restore a version.</p>
      <select aria-label="Document version" value={id} onChange={(event) => setSelected(event.target.value)}>
        {versions.map((node) => (
          <option value={node.id} key={node.id}>
            {node.starred && '★ '}
            {node.label} · {new Date(node.createdAt).toLocaleString()}
          </option>
        ))}
      </select>
      <pre>{text}</pre>
    </div>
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
