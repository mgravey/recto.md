import { useEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { errorName, type WorkspacePath } from '@recto/core';
import { DocumentSession, type DocumentSnapshot } from '@recto/document';
import {
  FileSystemAccessWorkspace,
  ensureDirectoryPermission,
  type GuardedWorkspace,
  type WorkspaceEntry,
} from '@recto/workspace';
import { commentRevision, parseComments } from '@recto/comments';
import { LocalCitationProvider, type CitationRecord } from '@recto/citations';
import {
  deletePendingSession,
  deleteProjectDrafts,
  forgetProject,
  listRecentProjects,
  rememberProject,
  rememberProjectFile,
  renameProject as persistProjectName,
  workspaceIdFor,
  loadPendingSession,
  loadRecentWorkspace,
  loadSettings,
  type RectoSettings,
  type RecentProject,
} from '@recto/settings';
import type { useComments } from './useComments.js';
import type { useGitRepository } from './useGitRepository.js';
import { copyLabel, isBrowserCopy, readLink, type RemoteLink } from '../remote/storage.js';
import { useEvent } from './useEvent.js';
import { examplePaper } from '../example/project.js';
import { addFiles, skippedDirectories } from '../add-files.js';
import { isDocumentLink, isTextFile } from '../workspace-files.js';
import { deleteProjectHistory } from './useDocumentHistory.js';
import { projectDocument } from '../project-document.js';
import { requestPersistentStorage } from '../browser-persistence.js';
import { rememberTabProject, tabProject } from '../tab-project.js';
import {
  AGENTS_PATH,
  SKILL_PATH,
  confirmAgentInstructions,
  planAgentInstructions,
  writeAgentInstructions,
} from '../agent-instructions.js';

interface Options {
  example?: boolean;
  comments(): ReturnType<typeof useComments>;
  repository(): ReturnType<typeof useGitRepository>;
  settingsRef: RefObject<RectoSettings>;
  setSettings(settings: RectoSettings): void;
  updateSettings(settings: RectoSettings): void;
  setNotice(notice: string | undefined): void;
  reportError(error: unknown): void;
  saveBeforeSwitch(): Promise<DocumentSnapshot | undefined>;
  onFolderReset(closing?: boolean): void;
  onDocumentLoading(): void;
  onDocumentOpened(
    path: WorkspacePath,
    base: string | undefined,
    firstBlock: string | undefined,
    fragment?: string,
  ): void;
}

/** A shared draft needs a stable project. Count overlapping operations through their last await. */
function useProjectOperations() {
  const pending = useRef(0);
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [paused, setPaused] = useState(false);

  function track<Args extends unknown[], Result>(operation: (...args: Args) => Result) {
    return async (...args: Args): Promise<Awaited<Result>> => {
      if (locked.current) throw new Error('Project actions are paused while writing together.');
      if (++pending.current === 1) setBusy(true);
      try {
        // Preserve the click's user activation for pickers and permission requests.
        return await operation(...args);
      } finally {
        if (--pending.current === 0) setBusy(false);
      }
    };
  }

  function pause() {
    // The ref closes the gap before React can disable controls and unregister agent tools.
    if (pending.current || locked.current) return false;
    locked.current = true;
    setPaused(true);
    return true;
  }

  function resume() {
    locked.current = false;
    setPaused(false);
  }

  return { busy, paused, pause, resume, track };
}

/** Owns folder generations, document loads and the live session subscription. */
export function useWorkspaceDocuments({
  example = false,
  comments,
  repository,
  settingsRef,
  setSettings,
  updateSettings,
  setNotice,
  reportError,
  saveBeforeSwitch,
  onFolderReset,
  onDocumentLoading,
  onDocumentOpened,
}: Options) {
  const operations = useProjectOperations();
  const { track } = operations;
  const [workspace, setWorkspace] = useState<GuardedWorkspace>();
  const [remote, setRemote] = useState<{ link: RemoteLink; token: string }>();
  const [rootName, setRootName] = useState('No folder open');
  const [recentProjects, setRecentProjects] = useState<readonly RecentProject[]>([]);
  const [unavailableProject, setUnavailableProject] = useState<RecentProject>();
  const [entries, setEntries] = useState<readonly WorkspaceEntry[]>([]);
  const [session, setSession] = useState<DocumentSession>();
  const [snapshot, setSnapshot] = useState<DocumentSnapshot>();
  const [fileVersion, setFileVersion] = useState<string>();
  const [initialFile, setInitialFile] = useState<{ path: WorkspacePath; generation: number; request: number }>();
  const documentRequest = useRef(0);
  const folderGeneration = useRef(0);
  const openWorkspace = useRef<FileSystemAccessWorkspace | undefined>(undefined);
  const activeSession = useRef<DocumentSession | undefined>(undefined);
  const fileVersionRef = useRef<string | undefined>(undefined);
  const workspaceIdRef = useRef<string | undefined>(undefined);
  const writingAgentInstructions = useRef(false);
  const removing = useRef(false);
  const openCopyId = remote && workspaceIdRef.current;
  useEffect(() => {
    if (!openCopyId || !navigator.locks) return;
    let release!: () => void;
    const lifetime = new Promise<void>((resolve) => {
      release = resolve;
    });
    void navigator.locks.request('recto:open:' + openCopyId, { mode: 'shared' }, () => lifetime).catch(reportError);
    return release;
  }, [openCopyId, reportError]);
  const [citations, setCitations] = useState<readonly CitationRecord[]>([]);
  const sessionSubscription = useRef<(() => void) | undefined>(undefined);
  const connectFolderEvent = useEvent(
    track((handle: FileSystemDirectoryHandle, generation: number) => connectFolder(handle, generation)),
  );
  const connectExample = useEvent(async (superseded: () => boolean) => {
    const { createExample } = await import('../example/create.js');
    if (superseded()) return;
    const { workspace: next, git } = await createExample();
    const nextEntries = await documentEntries(next);
    const records = await new LocalCitationProvider(next).index(bibliographies(nextEntries));
    if (superseded()) return;
    await repository().connect(git, superseded);
    if (superseded()) return;
    setRootName('Example project');
    setEntries(nextEntries);
    setCitations(records);
    setWorkspace(next);
    setInitialFile({ path: examplePaper, generation: folderGeneration.current, request: documentRequest.current });
  });
  // Open after React binds the new comment store and repository. A newer folder or file selection wins.
  const openInitialFile = useEvent((path: WorkspacePath) => openFile(path, undefined, 'restore'));
  useEffect(() => {
    if (initialFile?.generation === folderGeneration.current && initialFile.request === documentRequest.current)
      void openInitialFile(initialFile.path).catch(reportError);
  }, [initialFile, openInitialFile, reportError]);
  const reportProjectError = useEvent((error: unknown, project?: RecentProject) => {
    if (project && (errorName(error) === 'NotFoundError' || errorName(error) === 'NotAllowedError')) {
      setUnavailableProject(project);
      setNotice(`${project.name} is unavailable. Open the folder again or remove it from the list.`);
    } else reportError(error);
  });
  useEffect(() => {
    // A folder the user picks while this restore is pending wins over the remembered one.
    let disposed = false;
    const generation = folderGeneration.current;
    void loadSettings()
      .then((loaded) => {
        if (!disposed) {
          settingsRef.current = loaded;
          setSettings(loaded);
        }
      })
      .catch(() => undefined)
      .then(async () => {
        if (disposed || folderGeneration.current !== generation) return;
        if (example) return connectExample(() => disposed || folderGeneration.current !== generation);
        const previous = await loadRecentWorkspace();
        const projects = await listRecentProjects();
        if (disposed || folderGeneration.current !== generation) return;
        setRecentProjects(projects);
        const tab = tabProject();
        const bookmark = tab && projects.find((project) => project.id === tab.id);
        const handle = bookmark?.handle ?? previous;
        if (!handle) return;
        const project = bookmark ?? projects[0];
        try {
          const canOpen =
            (await isBrowserCopy(handle).catch(() => false)) || (await ensureDirectoryPermission(handle)) === 'granted';
          if (disposed || folderGeneration.current !== generation) return;
          if (canOpen) await connectFolderEvent(handle, generation);
          else if (project) {
            setUnavailableProject(project);
            setNotice(`Allow folder access to reopen ${project.name}.`);
          }
        } catch (error) {
          if (!disposed && folderGeneration.current === generation) reportProjectError(error, project);
        }
      })
      .catch(reportProjectError);
    return () => {
      disposed = true;
      folderGeneration.current += 1;
      documentRequest.current += 1;
      sessionSubscription.current?.();
    };
  }, [settingsRef, setSettings, setNotice, connectFolderEvent, reportProjectError, example, connectExample]);
  function canSwitchFolder(): boolean {
    if (removing.current) return false;
    if (comments().writeBusy.current) {
      setNotice('Wait for the comment to finish saving.');
      return false;
    }
    return (
      !activeSession.current?.snapshot().dirty ||
      settingsRef.current.autosave ||
      window.confirm('Discard unsaved edits and open another folder?')
    );
  }

  async function chooseFolder() {
    if (!canSwitchFolder()) return;
    if (!('showDirectoryPicker' in window)) {
      setNotice('Recto needs a Chromium desktop browser with folder access.');
      return;
    }
    const discarded = activeSession.current?.snapshot();
    const generation = ++folderGeneration.current;
    try {
      const handle = await (
        window as Window & {
          showDirectoryPicker(options: { mode: 'readwrite'; id: string }): Promise<FileSystemDirectoryHandle>;
        }
      ).showDirectoryPicker({ mode: 'readwrite', id: 'recto-workspace' });
      if ((await ensureDirectoryPermission(handle, true)) !== 'granted')
        throw new Error('Read/write permission was not granted.');
      if (generation === folderGeneration.current) await connectFolder(handle, generation, discarded);
    } catch (error) {
      if (generation === folderGeneration.current) reportError(error);
    }
  }

  async function selectProject(project: RecentProject) {
    if (workspace && workspaceIdRef.current === project.id) return;
    if (!canSwitchFolder()) return;
    const discarded = activeSession.current?.snapshot();
    const generation = ++folderGeneration.current;
    setUnavailableProject(undefined);
    try {
      // Invoke requestPermission synchronously in the click's activation, before saving or querying IDB.
      const permission = requestProjectPermission(project.handle);
      if ((await permission) !== 'granted' && !(await isBrowserCopy(project.handle).catch(() => false))) {
        if (generation !== folderGeneration.current) return;
        setUnavailableProject(project);
        setNotice(`Read/write access to ${project.name} was not granted. Try again or remove it from the list.`);
        return;
      }
      if (generation === folderGeneration.current) await connectFolder(project.handle, generation, discarded);
    } catch (error) {
      if (generation !== folderGeneration.current) return;
      reportProjectError(error, project);
    }
  }

  function resetFolder(closing = false) {
    onFolderReset(closing);
    openWorkspace.current?.close();
    openWorkspace.current = undefined;
    comments().clear();
    sessionSubscription.current?.();
    sessionSubscription.current = undefined;
    activeSession.current = undefined;
    workspaceIdRef.current = undefined;
    fileVersionRef.current = undefined;
    documentRequest.current++;
    setInitialFile(undefined);
    setWorkspace(undefined);
    setRemote(undefined);
    setEntries([]);
    setRootName('No folder open');
    setSession(undefined);
    setSnapshot(undefined);
    setFileVersion(undefined);
    setCitations([]);
    repository().reset();
  }

  async function removeSavedCopy(handle: FileSystemDirectoryHandle) {
    if (!(await isBrowserCopy(handle))) throw new Error('The saved copy is no longer available.');
    return removeProject(await workspaceIdFor(handle), handle);
  }

  async function removeProject(id: string, saved?: FileSystemDirectoryHandle) {
    if (removing.current) return false;
    const project =
      recentProjects.find((item) => item.id === id) ?? (unavailableProject?.id === id ? unavailableProject : undefined);
    const handle = saved ?? project?.handle;
    if (!handle) return false;
    removing.current = true;
    try {
      const current = workspaceIdRef.current === id;
      const generation = folderGeneration.current;
      const browser = Boolean(saved) || (await isBrowserCopy(handle));
      const check = () => {
        if (generation !== folderGeneration.current || current !== (workspaceIdRef.current === id))
          throw new Error('The open project changed. Please try again.');
        if (current && (comments().writeBusy.current || writingAgentInstructions.current))
          throw new Error('Wait for the project to finish saving.');
        return {
          dirty: (current && Boolean(activeSession.current?.snapshot().dirty)) || (browser && comments().hasDrafts(id)),
          close: () => {
            if (!current) return;
            folderGeneration.current++;
            rememberTabProject();
            // Dispose the editor and its final history flush before clearing this ID's storage.
            flushSync(() => resetFolder(true));
          },
        };
      };
      if (browser) {
        const { removeCopy } = await import('../remote/removal.js');
        if (!(await removeCopy(handle, id, project?.name ?? handle.name, current, check))) return false;
      } else {
        const state = check();
        if (state.dirty && !window.confirm('Close this folder with unsaved edits? Files on disk will not be deleted.'))
          return false;
        state.close();
      }
      if (browser || current) await forgetProject(id, { home: current, deletedCopy: browser });
      else await forgetProject(id);
      setRecentProjects((projects) => projects.filter((project) => project.id !== id));
      setUnavailableProject((item) => (item?.id === id ? undefined : item));
      if (browser) {
        comments().forgetDrafts(id);
        await Promise.all([deleteProjectDrafts(id), deleteProjectHistory(id)]);
      }
      setNotice(
        browser
          ? 'Browser copy deleted. The remote repository is unchanged.'
          : 'Removed from recent projects. Files on disk are unchanged.',
      );
      return true;
    } finally {
      removing.current = false;
    }
  }

  async function renameProject(id: string, label: string) {
    const trimmed = label.trim();
    await persistProjectName(id, trimmed);
    const target = recentProjects.find((project) => project.id === id);
    const resolvedName = trimmed || target?.handle.name;
    setRecentProjects((projects) =>
      projects.map((project) => (project.id === id ? { ...project, name: trimmed || project.handle.name } : project)),
    );
    if (workspaceIdRef.current === id && resolvedName) setRootName(resolvedName);
    setUnavailableProject((project) =>
      project?.id === id ? { ...project, name: trimmed || project.handle.name } : project,
    );
  }

  function updateBrowserCopy(link: RemoteLink, token: string) {
    setRemote({ link, token });
    const id = workspaceIdRef.current;
    if (!id || !remote || remote.link.branch === link.branch) return;
    const project = link.url.slice(0, -4);
    if (rootName === copyLabel(project, remote.link.branch))
      void renameProject(id, copyLabel(project, link.branch)).catch(reportError);
  }

  async function openBrowserCopy(handle: FileSystemDirectoryHandle, token: string) {
    if (!canSwitchFolder()) return;
    await connectFolder(handle, ++folderGeneration.current, activeSession.current?.snapshot(), token);
  }

  async function connectFolder(
    handle: FileSystemDirectoryHandle,
    generation: number,
    discarded?: DocumentSnapshot,
    token = '',
  ) {
    const superseded = () => generation !== folderGeneration.current;
    const timing = switchTiming(handle.name);
    // Recovery keys fall back to the folder name, but a broken registry must not stay silent.
    const workspaceId = await workspaceIdFor(handle).catch((error: unknown) => {
      reportError(error);
      return undefined;
    });
    if (superseded()) return;
    const next = new FileSystemAccessWorkspace(handle, workspaceId ? { id: workspaceId } : {});
    const link = (await isBrowserCopy(handle).catch(() => false)) ? await readLink(next) : undefined;
    // Validate access before replacing the working folder, including removed directory handles.
    timing('workspace id');
    const nextEntries = await documentEntries(next);
    timing(`file tree (${nextEntries.length} entries)`);
    if (superseded()) {
      next.close();
      return;
    }
    const leaving = activeSession.current;
    const documentContext = documentRequest.current;
    if (leaving?.snapshot().dirty) {
      if (settingsRef.current.autosave) {
        const saved = await saveBeforeSwitch();
        if (superseded()) return;
        if (!saved || leaving !== activeSession.current || leaving.snapshot().dirty) {
          setNotice('Save your edits before switching folders.');
          return;
        }
      } else {
        const current = leaving.snapshot();
        if (
          (current.path !== discarded?.path || current.revision !== discarded.revision) &&
          !window.confirm('Discard unsaved edits and open another folder?')
        )
          return;
      }
    }
    if (comments().writeBusy.current) {
      setNotice('Wait for the comment to finish saving.');
      return;
    }
    if (superseded()) return;
    const leavingRevision = leaving?.snapshot().revision;
    if (leaving?.snapshot().dirty)
      await deletePendingSession(pendingWorkspace(), leaving.snapshot().path).catch(() => undefined);
    if (superseded()) return;
    // A user can keep typing while persistence is pending; never drop a newer dirty revision.
    if (
      documentRequest.current !== documentContext ||
      (leaving?.snapshot().dirty && (settingsRef.current.autosave || leaving.snapshot().revision !== leavingRevision))
    ) {
      setNotice('Your document changed while opening the folder. Switch again when your edits are ready.');
      return;
    }
    if (comments().writeBusy.current) {
      setNotice('Wait for the comment to finish saving.');
      return;
    }
    resetFolder();
    openWorkspace.current = next;
    const initialRequest = documentRequest.current;
    workspaceIdRef.current = workspaceId;
    const tab = tabProject();
    const tabFile = tab && tab.id === workspaceId ? tab.path : undefined;
    rememberTabProject(workspaceId, tabFile);
    setWorkspace(next);
    if (link) requestPersistentStorage();
    setRemote(link ? { link, token } : undefined);
    setRootName(handle.name);
    setUnavailableProject(undefined);
    setEntries(nextEntries);
    const project = await rememberProject(handle).catch((error: unknown) => {
      reportError(error);
      return undefined;
    });
    if (superseded()) return;
    if (project) {
      setRootName(project.name);
      setRecentProjects((projects) => [project, ...projects.filter((item) => item.id !== project.id)].slice(0, 12));
    }
    const bibliographyPaths = bibliographies(nextEntries);
    timing('recent projects');
    const records = await new LocalCitationProvider(next).index(bibliographyPaths).catch(() => []);
    timing(`citations (${bibliographyPaths.length} .bib)`);
    if (superseded()) return;
    setCitations(records);
    const { IsomorphicGitRepository } = await import('@recto/git');
    if (superseded()) return;
    const configured = await repository().connect(new IsomorphicGitRepository(next), superseded);
    timing('git status, branches and history');
    if (superseded()) return;
    const latest = settingsRef.current;
    if (configured && (configured.displayName || configured.email))
      updateSettings({ ...latest, profile: { ...latest.profile, ...configured } });
    if (documentRequest.current !== initialRequest) return;
    setNotice(
      link
        ? 'Opened a browser copy. Save and commit locally, then use Git to sync.'
        : `Opened ${project?.name ?? handle.name}. Files stay on this device.${skippedEntriesNotice(next.skippedEntries)}`,
    );
    const initialPath = await projectDocument(next, nextEntries, tabFile ?? project?.lastFile, Boolean(link));
    if (initialPath && !superseded() && initialRequest === documentRequest.current)
      setInitialFile({ path: initialPath, generation, request: initialRequest });
  }

  const openWorkspaceLink = useEvent((path: string, fragment?: string) => {
    const entry = entries.find((item) => item.kind === 'file' && item.path === path);
    if (!entry) {
      setNotice(`${path} is not a file in this folder.`);
      return;
    }
    if (isDocumentLink(path)) void openFile(entry.path, fragment).catch(reportError);
    else setNotice(`${path} cannot be opened in Recto.`);
  });

  const openFile = track(openDocument);
  async function openDocument(path: WorkspacePath, fragment?: string, mode: 'select' | 'restore' | 'agent' = 'select') {
    if (!workspace || !comments().store) return;
    if (comments().writeBusy.current) {
      setNotice('Wait for the comment to finish saving.');
      return;
    }
    const current = activeSession.current?.snapshot();
    if (current?.dirty) {
      if (mode !== 'select') return;
      if (!window.confirm('Discard unsaved edits and open another file?')) return;
      if (!example) await deletePendingSession(pendingWorkspace(), current.path).catch(() => undefined);
    }
    onDocumentLoading();
    sessionSubscription.current?.();
    sessionSubscription.current = undefined;
    activeSession.current = undefined;
    setSession(undefined);
    setSnapshot(undefined);
    const request = comments().beginLoad();
    documentRequest.current += 1;
    const context = documentRequest.current;
    try {
      const stat = await workspace.stat(path);
      const source = await workspace.readFile(path);
      const git = repository().git;
      const base = git ? await git.readFileAtRef(path, 'HEAD').catch(() => '') : undefined;
      if (context !== documentRequest.current) return;
      const pending =
        mode !== 'agent' && !example
          ? await loadPendingSession(pendingWorkspace(), path).catch(() => undefined)
          : undefined;
      if (context !== documentRequest.current) return;
      const diskChanged = pending?.baseVersion !== undefined && pending.baseVersion !== stat.version;
      const restore =
        pending?.source !== undefined &&
        pending.source !== source &&
        window.confirm(
          `Recover browser-local edits from ${new Date(pending.updatedAt).toLocaleString()}?${diskChanged ? `\n\nWarning: ${path} changed on disk after these edits were made. Recovering replaces the newer disk version once saved.` : ''}`,
        );
      if (pending && !restore) await deletePendingSession(pendingWorkspace(), path).catch(() => undefined);
      const selectedSource = restore && pending ? pending.source : source;
      const legacy = parseComments(selectedSource);
      // Browser recovery stores clean prose; keep migration data from the original disk file.
      const diskLegacy = parseComments(source);
      const legacyCommit =
        legacy.threads.length || diskLegacy.threads.length
          ? git
            ? ((await git.history(1).catch(() => []))[0]?.oid ?? null)
            : null
          : null;
      const diskThreads = diskLegacy.threads.filter((thread) => !legacy.threads.some((item) => item.id === thread.id));
      const legacyRevision = legacy.threads.length
        ? await commentRevision(legacy.cleanSource, legacyCommit)
        : undefined;
      const diskRevision = diskThreads.length ? await commentRevision(diskLegacy.cleanSource, legacyCommit) : undefined;
      const migrationThreads = [
        ...legacy.threads.map((thread) => ({ ...thread, sourceRevision: legacyRevision! })),
        ...diskThreads.map((thread) => ({ ...thread, sourceRevision: diskRevision! })),
      ];
      const { threads, broken } = await comments().store!.loadWithIssues(path, migrationThreads);
      if (context !== documentRequest.current || !comments().isCurrentLoad(request)) return;
      const brokenNotice = comments().adopt(threads, migrationThreads, broken, path);
      const next = new DocumentSession(path, source);
      sessionSubscription.current = next.subscribe(setSnapshot);
      activeSession.current = next;
      setSession(next);
      if (legacy.cleanSource !== source) next.replace(legacy.cleanSource, 'system');
      const { blocks } = next.snapshot();
      const firstBlock = example ? blocks[0] : (blocks.find((block) => block.kind !== 'frontmatter') ?? blocks[0]);
      fileVersionRef.current = stat.version;
      setFileVersion(stat.version);
      onDocumentOpened(path, base, firstBlock?.id, fragment);
      if (!example && mode !== 'agent' && workspaceIdRef.current) {
        rememberTabProject(workspaceIdRef.current, path);
        if (mode === 'select') void rememberProjectFile(workspaceIdRef.current, path).catch(() => undefined);
      }
      setNotice(
        [
          migrationThreads.length
            ? 'Embedded comments will move to YAML sidecars when you save. The editor now shows clean Markdown.'
            : undefined,
          brokenNotice,
        ]
          .filter(Boolean)
          .join(' ') || undefined,
      );
      return next;
    } catch (error) {
      if (context === documentRequest.current) reportError(error);
    }
  }

  function pendingWorkspace() {
    return workspaceIdRef.current ? { id: workspaceIdRef.current, name: rootName } : rootName;
  }

  async function refreshWorkspace() {
    if (!workspace) return;
    const generation = folderGeneration.current;
    const nextEntries = await documentEntries(workspace);
    if (generation !== folderGeneration.current) return;
    setEntries(nextEntries);
    await comments().reload();
    const repo = repository();
    const git = repo.git;
    if (git) {
      repo.setGitStatus(await git.status());
      await repo.readBase();
    }
  }

  async function addWorkspaceFiles(input: string | File[]) {
    if (!workspace || example || removing.current || !input.length) return;
    const generation = folderGeneration.current;
    const request = documentRequest.current;
    let paths: WorkspacePath[];
    try {
      paths = await addFiles(workspace, input);
    } finally {
      if (generation === folderGeneration.current) await refreshWorkspace();
    }
    if (generation !== folderGeneration.current) return;
    const [path] = paths;
    if (
      path &&
      paths.length === 1 &&
      isTextFile(path) &&
      request === documentRequest.current &&
      !activeSession.current?.snapshot().dirty
    )
      await openFile(path);
    if (generation === folderGeneration.current)
      setNotice(
        (paths.length === 1 ? 'Added ' + path : 'Added ' + paths.length + ' files') +
          (remote ? '. Commit and push to publish changes.' : '.'),
      );
  }

  async function reloadAfterPull() {
    if (!workspace || !remote) return;
    const generation = folderGeneration.current;
    const nextEntries = await documentEntries(workspace);
    const records = await new LocalCitationProvider(workspace).index(bibliographies(nextEntries)).catch(() => []);
    if (generation !== folderGeneration.current) return;
    setEntries(nextEntries);
    setCitations(records);
    const current = activeSession.current?.snapshot();
    if (!current || current.dirty) return;
    if (nextEntries.some((entry) => entry.path === current.path && entry.kind === 'file')) {
      await openFile(current.path, undefined, 'restore');
    } else {
      onDocumentLoading();
      documentRequest.current++;
      sessionSubscription.current?.();
      sessionSubscription.current = undefined;
      activeSession.current = undefined;
      fileVersionRef.current = undefined;
      setFileVersion(undefined);
      setSession(undefined);
      setSnapshot(undefined);
      comments().clear();
      repository().setGitBase(undefined);
      setNotice(`${current.path} was removed by the pull.`);
    }
  }

  async function addAgentInstructions(guideUrl: string) {
    if (!workspace || writingAgentInstructions.current) return;
    writingAgentInstructions.current = true;
    try {
      const plan = await planAgentInstructions(workspace, guideUrl);
      if (openWorkspace.current !== workspace) return;
      if (!plan.agents && !plan.skill && !plan.createClaude) {
        setNotice('Agent instructions are already up to date.');
        return;
      }
      const current = activeSession.current?.snapshot();
      if (plan.agents && current?.path === AGENTS_PATH && current.dirty) {
        setNotice('Save your edits to AGENTS.md before adding agent instructions.');
        return;
      }
      if (plan.skill && current?.path === SKILL_PATH && current.dirty) {
        setNotice(`Save your edits to ${SKILL_PATH} before adding agent instructions.`);
        return;
      }
      if (!confirmAgentInstructions(plan, rootName)) return;
      const message = await writeAgentInstructions(workspace, plan);
      if (openWorkspace.current === workspace) {
        await refreshWorkspace();
        if (openWorkspace.current === workspace) setNotice(message);
      }
    } finally {
      writingAgentInstructions.current = false;
    }
  }

  async function loadCitations() {
    if (!workspace) return;
    const paths = bibliographies(entries);
    const provider = new LocalCitationProvider(workspace);
    const generation = folderGeneration.current;
    try {
      const next = await provider.index(paths);
      if (generation === folderGeneration.current) setCitations(next);
    } catch (error) {
      reportError(error);
    }
  }

  return {
    operations,
    workspace,
    rootName,
    entries,
    session,
    snapshot,
    fileVersion,
    setFileVersion,
    activeSession,
    documentRequest,
    fileVersionRef,
    workspaceIdRef,
    citations,
    recentProjects,
    unavailableProject,
    selectProject: track(selectProject),
    removeProject: track(removeProject),
    removeSavedCopy: track(removeSavedCopy),
    renameProject: track(renameProject),
    chooseFolder: track(chooseFolder),
    openBrowserCopy: track(openBrowserCopy),
    updateBrowserCopy,
    reloadAfterPull: track(reloadAfterPull),
    remote,
    setRemote,
    openFile,
    openWorkspaceLink,
    pendingWorkspace,
    loadCitations,
    refreshWorkspace: track(refreshWorkspace),
    addWorkspaceFiles: track(addWorkspaceFiles),
    addAgentInstructions: track(addAgentInstructions),
  };
}

function bibliographies(entries: readonly WorkspaceEntry[]) {
  return entries
    .filter((entry) => entry.kind === 'file' && /\.(?:bib|bibtex)$/i.test(entry.path))
    .map((entry) => entry.path);
}

/** Lists the tree with a few directories in flight at once; each browser listing is a separate IPC round trip. */
export async function documentEntries(
  workspace: GuardedWorkspace,
  concurrency = 8,
): Promise<readonly WorkspaceEntry[]> {
  const result: WorkspaceEntry[] = [];
  const pending: (WorkspacePath | undefined)[] = [undefined];
  let active = 0;
  await new Promise<void>((resolve, reject) => {
    let failed = false;
    const pump = () => {
      if (failed) return;
      if (!pending.length && !active) {
        resolve();
        return;
      }
      while (active < concurrency && pending.length) {
        const parent = pending.shift();
        active++;
        workspace.listFiles(parent).then(
          (entries) => {
            for (const entry of entries) {
              if (entry.kind === 'directory' && skippedDirectories.has(entry.path.split('/').at(-1)!)) continue;
              result.push(entry);
              if (entry.kind === 'directory') pending.push(entry.path);
            }
            active--;
            pump();
          },
          (error: unknown) => {
            failed = true;
            reject(error);
          },
        );
      }
    };
    pump();
  });
  return result.sort((a, b) => a.path.localeCompare(b.path));
}

/** Opt-in switch profiling: run `localStorage.setItem('recto:timing', '1')` and reload. */
function switchTiming(name: string): (step: string) => void {
  const enabled = typeof localStorage !== 'undefined' && localStorage.getItem('recto:timing') === '1';
  const start = performance.now();
  let last = start;
  return (step) => {
    if (!enabled) return;
    const now = performance.now();
    console.info(`[recto] open ${name}: ${step} ${Math.round(now - last)} ms (total ${Math.round(now - start)} ms)`);
    last = now;
  };
}

function skippedEntriesNotice(skipped: ReadonlySet<string>): string {
  if (!skipped.size) return '';
  const names = [...skipped].slice(0, 3).join(', ');
  return ` ${skipped.size} item(s) were skipped because Recto cannot address their names: ${names}${skipped.size > 3 ? ', …' : ''}.`;
}

/** Avoid queryPermission's asynchronous boundary before requesting access from a stored bookmark. */
export function requestProjectPermission(handle: FileSystemDirectoryHandle): Promise<PermissionState> {
  const capable = handle as FileSystemDirectoryHandle & {
    requestPermission?(options: { mode: 'readwrite' }): Promise<PermissionState>;
  };
  return capable.requestPermission
    ? capable.requestPermission({ mode: 'readwrite' })
    : ensureDirectoryPermission(handle, true);
}
