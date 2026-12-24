<img src="apps/web/public/brand/recto-mark.svg" alt="Recto’s open book with an R on the right" width="88" height="88">

# Recto

**Write in Recto. Publish with Quarto.**

[Recto](https://recto.md/) is a browser-based editor for Markdown and Quarto (`.qmd`). Open a local folder and keep your files on your own device. Recto runs entirely in your browser, without a backend, proxy or Recto account.

Preview your paper as you write, review changes with Git and export PDF, HTML or DOCX using Pandoc and Typst. For a full [Quarto](https://quarto.org/) render, save the project and run Quarto separately. Recto is an independent editor and never runs code cells.

## Try an example

Select **Try an example** on the welcome screen or open [The sipping window](https://recto.md/?example). The paper opens without folder access. Pause or replay the animated cooling chart to compare all three cups at the same moment. Change the title, follow a cross-reference, or select **Review suggestions** to accept or reject two edits. Open `tips.md` for more ideas.

**Save** keeps edits in this tab. Choose **Download project** to keep a ZIP with the current source, bibliography, figure, tips and comments. Unzip it and open the folder to continue working. Resetting, leaving or reloading the example starts it over. For a finished paper, choose **Export** and select PDF, HTML or DOCX.

The [Recto logo](./brand/README.md) opens like a book on the welcome screen. Only the orange page moves while you write. Turn on reduced motion in your system settings to keep the logo still.

## Current implementation (0.1 technical preview)

- Chromium directory opening with direct text and binary file access
- Compact-by-default folder tree that emphasizes Markdown/QMD files, mutes unrelated branches, and supports copyable workspace paths with document-relative insertion on paste
- Modular workspace, document, rendering, citation, Git, review, comment, and export packages
- CodeMirror source editing with line numbers, live Git change markers in the gutter, and one synchronized toolbar toggle for word-level tracked changes with green additions and red struck-through deletions in both the source and rendered views
- A browser-local modification tree with undo/redo branches, starred versions, keyboard branch switching, and read-only Source/Rendered comparisons
- A source-backed ProseMirror visual editor that edits recognized blocks without rewriting untouched source
- A scholarly rendered view with numbered sections/tables/figures, `.unnumbered` headings, semantic equations, hidden Markdown HTML comments, placed `#refs` bibliographies, securely restored document-relative local images including first-page PDF figures, citations, cross-references, callouts, and figure layouts
- An optional **A4** button in the Rendered toolbar for a paper view with margins and numbered pages. The default paper view and PDF use 12 pt Source Serif 4 with 20 mm margins. Lower **Settings → A4 font size (pt)** to fit more text per page in the preview. Use − and + to zoom the entire sheet without changing page breaks. Click the percentage to reset. Settings offers custom viewer line spacing and optional A4 line numbers for reviewing prose. These display preferences stay in this browser. Use document front matter to change PDF typography and paper size.
- A rendered title block from YAML front matter (title, subtitle, authors with Quarto-style affiliations, email/ORCID, date, abstract, keywords) that matches the exported PDF, HTML and DOCX
- Static Quarto/knitr chunk visibility, mapped hidden chunks, intentional inline-expression placeholders, and numbered chunk figures resolved from workspace images without running code
- A persistent overlay document outline with two heading levels by default, separate icon toggles for figures and tables, and direct navigation, plus in-view navigation for internal links and unobtrusive Ctrl/Cmd-click DOI access on citations
- Regenerate a local figure at the same path and the rendered view picks it up automatically, even if the manuscript has unsaved edits. This also works for PDF figures and images referenced by Quarto chunks.
- Bidirectional block/character navigation, paired active-paragraph highlighting, shared search highlighting, and interaction-owned center-line alignment
- Persistent font-family and display-size controls that proportionally scale each writing surface without affecting export typography, plus optional justified viewer text
- A live detachable visual/rendered viewer for a second window or monitor, with focus and reattach controls
- Use **Hide source** beside the Source heading to give Rendered or Visual the full workspace while commenting or editing. **Show source** in the viewer toolbar restores the split. The browser remembers both visibility and split width. Detaching the viewer always shows Source in the main window.
- Persisted drag handles for resizing the file tree and balancing the source and viewer panes
- Intent-locked pane synchronization that continuously follows whichever pane the user scrolls without feedback loops
- Git-tracked YAML comment sidecars keep Markdown clean: one directory per thread and one file per reply, with branch-local resolution history, revision-aware anchors, and automatic migration of legacy embedded comments on save; selections and comment cards work in both source and rendered views
- Open **Comments** and click between sentences or select a passage in Source or Rendered. The new comment box stays at the bottom as you scroll. **Add comment** or Ctrl/Cmd+Enter posts the note and reveals it in the list. Click the excerpt on a thread to return to its location.
- Choose **Edit** on your own comments or replies, then **Save edit** or press Ctrl/Cmd+Enter. Escape cancels. Unsent drafts and edits stay with each file in the current tab. Optional on-device voice comments support tapping Alt+V (Option+V on Mac) to toggle dictation or holding it to speak.
- Direct-folder local Git status/diff, staging, commits, history, branch create/rename/delete, checkout, inline tracked-change branch review with a bold and directly clickable active revision, stable cross-pane navigation after decisions, automatic next-pending navigation, and immediately rendered per-change or bulk decisions; initial review diffing runs off the UI thread, author attribution fills in asynchronously, and accept/reject updates reuse the existing rendered document
- Opt-in Conventional Commit suggestions from Chrome's on-device Gemini Nano model after explicit saves, with editable review, large-diff reduction, and guarded one-click local commits
- Worker-isolated HTML/DOCX export through Pandoc WASM and PDF export through Pandoc-to-Typst plus Typst WASM, with the preview's section, figure, table and equation numbers, resolved `@fig-`/`@tbl-`/`@eq-`/`@sec-` cross-references and chunk figures, including documents and resources stored in nested folders, header-selected DOCX/HTML/Typst templates, and setting-based paragraph justification when no template styling is supplied
- Download, native Save As, and save-beside-source export targets with visible step-by-step progress and cancellation
- Switch projects with **Ctrl/Cmd+Shift+O** or choose the folder again. Recto reopens the last file you selected in each recent project, including after a page reload if folder access is still granted. If the file has moved or been deleted, choose another file from the tree.
- Browser-only settings, local author profiles, and IndexedDB crash-recovery drafts
- By default, when another app changes the open file, Recto reloads it and shows an orange notice for five seconds. **Undo** restores the previous text. If you have unsaved edits, the prompt stays open until you choose **Load disk version** or **Keep mine**. **Keep mine** marks the editor text as unsaved so the next save can replace the disk version you reviewed.
- Live system/light/dark themes, global save/find shortcuts, folder-scoped async operations, and leased preview image URLs
- App behavior composed from workspace, save, review, navigation, comment, preview, export, and Git hooks
- Light and dark themes
- Opens offline after the first visit; export engines can be stored for offline export from Settings
- UTC build-date identity (with timestamp and optional Git revision) in the status bar, Settings, and welcome footer; development servers display `dev`
- Debounced document and selection statistics with text-only/citation-label counts, caption inclusion, scholarly object totals, and clickable H1 word breakdowns
- Automatic lookup of `[@doi:…]` and `[@arxiv:…]` citations (pandoc-smart-cite syntax) on doi.org, cached in the browser only
- A guide for AI agents, served with the app at [`agent-guide.md`](https://recto.md/agent-guide.md) (and linked from `llms.txt`), explaining how to structure a project folder, documents, citations and review comments for Recto

Recto deliberately does not execute QMD code cells, upload files or document contents, provide accounts, or connect to Git remotes. The only outside requests are the optional DOI/arXiv citation lookups, which send just the identifier.

This is not yet a production release. Native-Git interoperability, the full Pandoc/QMD fixture matrix, conflict review, and PDF fidelity still require the release-gate testing listed in [DOCUMENTATION.md](./DOCUMENTATION.md).

## Development

Requirements: Node.js 22.13+ and pnpm 11+.

```sh
pnpm install
pnpm dev
pnpm check
```

Vitest includes deterministic jsdom tests for serialized saves, document replacement, workspace restore/link routing, review cancellation, preview URL lifetimes, the source editor, the rendered preview, inspector panels, the AI commit proposal flow, and offline caching. They use React DOM directly, stub the layout APIs that jsdom lacks, and stub Chrome's `LanguageModel` global so model progress, failures and cancellation are tested without a model download.

`pnpm check` runs dependency boundaries, Prettier, ESLint, strict TypeScript checks, tests with coverage thresholds, and the production build. Use `pnpm format` to fix formatting, `pnpm lint` for type-aware promise/assertion checks and React hook rules, or `pnpm vitest run --coverage` for the per-file V8 text coverage table and HTML reports in `coverage/`. Workspace boundaries check imports, re-exports, private paths, cycles, and unused `@recto/*` declarations.

Open the app over HTTPS or on localhost in a desktop Chromium browser (Chrome, Edge, Opera, Vivaldi or Arc). Firefox and Safari lack the required [directory picker](https://developer.mozilla.org/en-US/docs/Web/API/Window/showDirectoryPicker#browser_compatibility). Chrome on Android exposes it starting with version 132, but Recto's full workflow there is unverified. See [AGENTS.md](./AGENTS.md) for the browser support check.

AI commit suggestions additionally require the Chrome Prompt API, compatible desktop hardware, an unmetered connection, and at least 22 GB free on the volume containing the Chrome profile. The feature is disabled by default. Selecting it in Settings immediately asks Chrome to create a local session, which triggers Gemini Nano's browser-managed download when needed and reports preparation progress inline. Chrome API rejections are shown as red errors; a slow download is never treated as a failure based only on elapsed time. This browser component download may not appear in the page's DevTools Network panel; inspect `chrome://on-device-internals` for authoritative model status. Only the candidate Git diff is processed by the on-device model, and Recto does not use a cloud fallback.

For a browser-level export check during development, open `/export-smoke.html` from the Vite server. It runs HTML, DOCX, and PDF through the same dedicated worker as the application without reading a local folder.

`pnpm build` writes a relocatable static application to `apps/web/dist`. Serve that directory over HTTPS or localhost; opening `index.html` directly does not provide the secure context required by the File System Access API.

## GitHub Pages deployment

The deployment target is `https://recto.md/`. GitHub Actions checks, builds and deploys `apps/web/dist` on pushes to `master`. Set the project's custom domain in **Settings → Pages**. See the [domain and deployment checklist](./DOCUMENTATION.md#github-pages) for DNS, HTTPS and provider sign-in.

## Sharing review comments

Commit `.recto/comments/` alongside your documents to share comments across branches. Replies use separate files so concurrent discussions merge cleanly. AI-assisted document commits include the open document’s sidecars; the Git panel also supports staging them manually. See [comment storage](./DOCUMENTATION.md#comments) for the YAML layout and merge behavior.

## Working with AI agents

Start with [llms.txt](https://recto.md/llms.txt) for links to the editor, example, guide and Node helper. The public website alone gives an agent no access to your project. In browsers with WebMCP, opening a folder registers tools for the current tab independently of the folder channel. The inbox tools require the channel. The welcome screen and example register no tools.

To share the [guide for AI agents](https://recto.md/agent-guide.md), click **Copy link** beside **Guide for AI agents** in the bottom status bar while a document is open. The same button is on the welcome screen and in Settings. Copying the link works with the agent channel off.

The guide covers project layout, document syntax, review comments, preview and export. Once Recto is ready offline, you can open the guide and `llms.txt` without a connection.

Use **Settings → Add agent instructions to this folder** to help a writing agent discover Recto. After you review the proposed text, Recto adds or updates a `## Recto` section in the folder's `AGENTS.md` and creates a `CLAUDE.md` import if the file is absent. Recto reloads files the agent changes while they are open.

Turn on **Settings → Let AI agents talk to this tab for _folder name_** to let an agent in that folder see which document and selection you have open and ask Recto to open, save or export a document (PDF, HTML, DOCX) through `.recto/agent/`. Every folder starts with the channel off, including after an upgrade from the former browser-wide setting. Revoke access from the allowed-folders list in Settings; **Agent channel on** in the status bar opens it.

After changing the open document on disk, an agent can call `check` to wait for current preview diagnostics or learn that a disk change needs your attention. It can also select a passage with `open` and export another document from disk while you keep working on the current one. See [agent channel protocol](./apps/web/public/agent-guide.md#12-talking-to-the-open-recto-tab).
While Recto is listening, agents can list review threads, add a comment by quoting saved source text, and reply by thread ID. Recto writes the Git-tracked sidecars and updates the open document's Comments panel.
Recto copies `recto-agent.mjs` into the channel folder, so agents with Node.js 18 or later can use it on the command line or as a local MCP server.
An agent can commit proposed edits on a local Git branch and ask Recto to show them as tracked changes. You can accept or reject each change, then apply and save the reviewed result. A linked worktree lets the agent commit while you keep the main checkout open. See [Proposing edits for review](./apps/web/public/agent-guide.md#proposing-edits-for-review).

With the channel on, use **Ask AI agent** on a selection or **Send to AI agent** on a comment thread, and open Settings from the status bar to review or withdraw pending requests.

See [DOCUMENTATION.md](./DOCUMENTATION.md) for architecture, formats, limitations, and test guidance.

## License

Recto is distributed under GPL-2.0-or-later so a distribution may include Pandoc WASM. See [LICENSE](./LICENSE) and [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).
