<img src="apps/web/public/brand/recto-mark.svg" alt="Recto’s open book with an R on the right" width="88" height="88">

# Recto

**Write in Recto. Publish with Quarto.**

[Recto](https://recto.md/) is a browser-based editor for Markdown and Quarto (`.qmd`). Open a local folder or work offline on a browser copy of a GitHub or GitLab repository. Editing, storage and Git operations run in your browser. GitHub sign-in and one-link pairing use separate optional Workers. No Recto account is required.

Preview your paper as you write, review changes with Git and export PDF, HTML or DOCX using Pandoc and Typst. For a full [Quarto](https://quarto.org/) render, save the project and run Quarto separately. Recto is an independent editor and never runs code cells.

[Getting started](https://recto.md/getting-started.html) walks through editing a sample paper, previewing citations and exporting a document.

## Open a remote repository

1. On the welcome screen, choose the **GitHub** or **GitLab** logo to sign in. To paste a link such as `https://github.com/octocat/Spoon-Knife`, choose **Custom server → Repository URL**. Public projects usually work without a token. From an open project, use the project menu → **Open remote repository**.
2. Select a repository from your list or choose **Load branches** after pasting a URL. Pick a branch and select **Open browser copy**. To change your choice, click another repository or provider directly. Recto downloads the selected branch’s current files and starts a separate local Git history on `main`. Reopen it offline from recent projects or **Saved copies**.
3. Edit and save. In **Settings**, set your display name and Git email before your first commit. Use **Git** to stage files and commit locally. Saving and committing never publish changes.
4. Select **Sync repository** in the status bar or **Git → Fetch, pull or push…**. **Fetch** checks for updates without changing working files. **Pull** merges into a clean local `main`. **Push** publishes the listed committed file changes as **one new commit** on the selected remote branch. Check the destination, file list and message first. To keep the current remote branch untouched, choose **Push to → New branch**, edit the suggested name if needed and select **Create branch and push**. This copy then follows the new remote branch. The local sync branch stays `main`. Local and remote commit IDs differ. Use a native clone for complete history or to sync an existing local folder.

### Connect an account

Choose **GitHub** for github.com or **GitLab** for gitlab.com. For an institutional GitLab, choose **Custom server → Browse server**, leave **Server type** on **GitLab** and enter the trusted HTTPS base address, such as `https://gitlab.university.edu` or `https://example.org/gitlab`. Omit the group and project. Choose **Access token** to use a token from that server, or **GitLab sign-in** if you have its OAuth Application ID. GitHub Enterprise Server is also available under **Server type**. Custom servers must allow browser API requests from the Recto site.

- **Provider sign-in** opens the provider’s consent screen when a shared app is configured. Review access, approve and choose a repository. No browser extension is needed. GitLab handles the exchange directly. For GitHub, a small Worker on the Recto domain exchanges the authorization code. Repository requests go straight to your provider.
- **Access token** works on a fully static deployment. Follow the link in the dialog to create a short-lived token on your server, then paste it in Recto and select **Browse repositories**. Limit access to the repositories you need. For GitHub, choose Contents read access or read and write for publishing. For GitLab, choose `read_api` for reading or `api` for publishing.

The [public registry](./apps/web/src/remote/oauth-apps.json) includes shared GitHub.com and GitLab.com sign-in for `https://recto.md/`. You only need to authorize Recto with your account. GitLab sign-in runs directly in the browser. GitHub sign-in also requires a Worker configured with the matching secret. Other deployments can [register their own applications](./DOCUMENTATION.md#account-setup). Public repository URLs and access tokens work without registration.

After approval, the popup closes and your repositories appear in the original browser tab or installed Recto app. If the popup shows a second editor, close it, save your work and choose **Update ready · Reload** in Recto. If there is no update button, close all Recto tabs and app windows, reopen Recto and sign in again. Keep your site data so you retain your browser copies.

GitHub OAuth requests full access to public and private repositories by default. Choose a narrower option for public work. GitLab preselects **Allow publishing changes** for creating repositories and pushing edits. Clear it before signing in for read-only access. Reconnect to change a previous grant. Token setup also requests write access by default. Saving or committing locally never pushes automatically. Each self-hosted server needs its own registration for shared sign-in.

### Find or create a project

- While signed in, choose the cloud icon **Your repositories** or **Open remote repository** to return to the list. The provider buttons and **Custom server** stay above the list while you choose a branch. **Saved copies** appears in the repository dialog only when a browser copy exists. **Refresh list** reloads the first page.
- Repositories start in order of last push on GitHub or last activity on GitLab. **Sort by → Papers first** checks filenames on the default branches of loaded repositories. It prioritizes `paper.qmd` and `paper.md`, then other `.qmd` files, with recent activity first within each group. Filter by repository or matching path. **Load more repositories** extends the search.
- **New repository** creates a repository in your personal account. Check the server, name and visibility before confirming. The default is **Private**. Recto creates a README and a starter `paper.qmd` on the provider, then opens a browser copy.
- In the workspace header, **New file** creates an editable file such as `chapters/methods.qmd`. **Add files** copies selected files, including figures and bibliographies, to the project root. Choose unused names. Save, stage, commit and push to publish these additions.
- To choose a starting document for the team, commit a root `recto.json` containing `{"open":"chapters/start.qmd"}`. A returning user’s last editable file takes precedence. Without a valid hint Recto prefers Quarto files, starting with `index.qmd`, `main.qmd` and `paper.qmd`.

The account stays in the current window’s memory across project switches. Choose **Disconnect** in the account list or **Forget token** in Sync to clear the corresponding credential. Reloading clears all connections. To see the GitHub consent screen again, revoke Recto under [Authorized OAuth Apps](https://github.com/settings/applications) in your personal GitHub settings. Credentials stay out of Git metadata and downloads.

**Removing a project.** The trash button permanently deletes that browser copy, including its local history. Clean copies are deleted immediately. Recto asks first if there are unsaved edits, comment drafts, recovery drafts, uncommitted or ignored files, unpushed commits, or if it cannot verify the copy. The remote repository stays intact. Removing a local folder forgets the shortcut and leaves files on disk. Removing the open project returns to the welcome screen. **Download working files (.zip)** in Sync saves working files, including the open editor text and saved comments. Git history stays in the browser. Clearing site data or storage eviction can erase all browser copies.

This preview targets small writing projects. Provider rate limits apply, particularly on anonymous GitHub downloads. See [browser repository limits](./DOCUMENTATION.md#browser-repositories).

## Try an example

Select **Try an example** on the welcome screen or open [The sipping window](https://recto.md/?example). The paper opens without folder access. Pause or replay the animated cooling chart to compare all three cups at the same moment. Change the title, follow a cross-reference, or select **Review suggestions** to accept or reject two edits. Open `tips.md` for more ideas.

**Save** keeps edits in this tab. Choose **Download project** to keep a ZIP with the current source, bibliography, figure, tips and comments. Unzip it and open the folder to continue working. Resetting, leaving or reloading the example starts it over. For a finished paper, choose **Export** and select PDF, HTML or DOCX.

The [Recto logo](./brand/README.md) opens like a book on the welcome screen. Only the orange page moves while you write. Turn on reduced motion in your system settings to keep the logo still.

For a local checkout, use the [SVG mark](apps/web/public/brand/recto-mark.svg) as the T3 project icon and the [512 px PNG](apps/web/public/brand/recto-512.png) as the Finder folder icon.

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
- After an outside app updates your open file, choose **Show changes** on the reload notice to compare the versions in Source and Rendered. Later, select **Changed outside Recto** in History and choose **Show external changes**.
- Persistent font-family and display-size controls that proportionally scale each writing surface without affecting export typography, plus optional justified viewer text
- A live detachable visual/rendered viewer for a second window or monitor, with focus and reattach controls
- Use **Hide source** beside the Source heading to give Rendered or Visual the full workspace while commenting or editing. **Show source** in the viewer toolbar restores the split. The browser remembers both visibility and split width. Detaching the viewer always shows Source in the main window.
- Persisted drag handles for resizing the file tree and balancing the source and viewer panes
- Intent-locked pane synchronization that continuously follows whichever pane the user scrolls without feedback loops
- Older Markroot discussions open automatically. The first change to a thread copies its history into `.recto/comments` and leaves the original files intact.
- Git-tracked YAML comment sidecars keep Markdown clean: one directory per thread and one file per reply, with branch-local resolution history, revision-aware anchors, and automatic migration of legacy embedded comments on save; selections and comment cards work in both source and rendered views
- Open **Comments** and click between sentences or select a passage in Source or Rendered. The new comment box stays at the bottom as you scroll. **Add comment** or Ctrl/Cmd+Enter posts the note and reveals it in the list. Click the excerpt on a thread to return to its location.
- Choose **Edit** on your own comments or replies, then **Save edit** or press Ctrl/Cmd+Enter. Escape cancels. Unsent drafts and edits stay with each file in the current tab. Optional on-device voice comments support tapping Alt+V (Option+V on Mac) to toggle dictation or holding it to speak.
- Direct-folder local Git status/diff, staging, commits, history, branch create/rename/delete, checkout, inline tracked-change branch review with a bold and directly clickable active revision, stable cross-pane navigation after decisions, automatic next-pending navigation, and immediately rendered per-change or bulk decisions; initial review diffing runs off the UI thread, author attribution fills in asynchronously, and accept/reject updates reuse the existing rendered document
- Opt-in Conventional Commit suggestions from Chrome's on-device Gemini Nano model after explicit saves, with editable review, large-diff reduction, and guarded one-click local commits
- Worker-isolated HTML/DOCX export through Pandoc WASM and PDF export through Pandoc-to-Typst plus Typst WASM, with the preview's section, figure, table and equation numbers, resolved `@fig-`/`@tbl-`/`@eq-`/`@sec-` cross-references and chunk figures, including documents and resources stored in nested folders, header-selected DOCX/HTML/Typst templates, and setting-based paragraph justification when no template styling is supplied
- Download, native Save As, and save-beside-source export targets with visible step-by-step progress and cancellation
- Switch projects with **Ctrl/Cmd+Shift+O** or choose the folder again. Reloading reopens this tab’s project and file even if another tab opened something else. Browser copies reopen offline. If your browser needs permission to access a local folder again, select **Reopen**. If that file is missing, Recto checks for a project starting document.
- Browser-only settings, local author profiles, and IndexedDB crash-recovery drafts. Recto requests persistent storage for browser copies and shared drafts. Browsers can decline, and clearing site data still removes local work.
- By default, when another app changes the open file, Recto reloads it and shows an orange notice for five seconds. **Undo** restores the previous text. If you have unsaved edits, the prompt stays open until you choose **Load disk version** or **Keep mine**. **Keep mine** marks the editor text as unsaved so the next save can replace the disk version you reviewed.
- Live system/light/dark themes, global save/find shortcuts, folder-scoped async operations, and leased preview image URLs
- App behavior composed from workspace, save, review, navigation, comment, preview, export, and Git hooks
- Light and dark themes
- Both the editor and guest page can reopen offline. Before going offline, use **Settings → Offline** to download the export engines and PDF fonts, including math fonts.
- UTC build-date identity (with timestamp and optional Git revision) in the status bar, Settings, and welcome footer; development servers display `dev`
- Debounced document and selection statistics with text-only/citation-label counts, caption inclusion, scholarly object totals, and clickable H1 word breakdowns
- Automatic lookup of `[@doi:…]` and `[@arxiv:…]` citations (pandoc-smart-cite syntax) on doi.org, cached in the browser only
- A guide for AI agents, served with the app at [`agent-guide.md`](https://recto.md/agent-guide.md) (and linked from `llms.txt`), explaining how to structure a project folder, documents, citations and review comments for Recto

Recto never executes QMD code cells. Your folder stays local. **Write together** sends the document’s full source, shared discussions, cited DOI details and selected image previews to approved guests. For browser copies, only an explicit push sends committed changes to the chosen provider. Optional DOI/arXiv citation lookups send just the identifier. External preview resources require permission.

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

Open the app over HTTPS or on localhost. Browser repositories require writable Origin Private File System storage and work independently of the directory picker. Public project imports and offline restore have been tested in desktop Chrome. For local folders, use a desktop Chromium browser (Chrome, Edge, Opera, Vivaldi or Arc). Firefox and Safari lack the required [directory picker](https://developer.mozilla.org/en-US/docs/Web/API/Window/showDirectoryPicker#browser_compatibility). Chrome on Android exposes it starting with version 132, but Recto's full workflow there is unverified. See [AGENTS.md](./AGENTS.md) for the browser support check.

AI commit suggestions additionally require the Chrome Prompt API, compatible desktop hardware, an unmetered connection, and at least 22 GB free on the volume containing the Chrome profile. The feature is disabled by default. Selecting it in Settings immediately asks Chrome to create a local session, which triggers Gemini Nano's browser-managed download when needed and reports preparation progress inline. Chrome API rejections are shown as red errors; a slow download is never treated as a failure based only on elapsed time. This browser component download may not appear in the page's DevTools Network panel; inspect `chrome://on-device-internals` for authoritative model status. Only the candidate Git diff is processed by the on-device model, and Recto does not use a cloud fallback.

For a browser-level export check during development, open `/export-smoke.html` from the Vite server. It runs HTML, DOCX, and PDF through the same dedicated worker as the application without reading a local folder.

`pnpm build` writes a relocatable static application to `apps/web/dist`. Serve that directory over HTTPS or localhost; opening `index.html` directly does not provide the secure context required by the File System Access API.

## GitHub Pages deployment

The deployment target is `https://recto.md/`. GitHub Actions checks, builds and deploys `apps/web/dist` on pushes to `master`. Set the project's custom domain in **Settings → Pages**. See the [domain and deployment checklist](./DOCUMENTATION.md#github-pages) for DNS, HTTPS and provider sign-in.

## Sharing review comments

Commit `.recto/comments/` alongside your documents to share comments across branches. Replies use separate files so concurrent discussions merge cleanly. AI-assisted document commits include the open document’s sidecars; the Git panel also supports staging them manually. See [comment storage](./DOCUMENTATION.md#comments) for the YAML layout and merge behavior.

## Follow presenter demo

Open [the demo](https://recto.md/follow.html) or visit `/follow.html` on the Vite server. This standalone experiment runs a host and two guests in one tab. It uses a disposable sample document. Reloading discards edits. Live **Write together** rooms use opt-in following. Automatic following, the smoothing slider and scripted gestures are demo controls.

1. Choose a **Presenter** and try **Jump to section**, scrolling, selecting text or typing. Turn on **Add third view** to see two followers at once.
2. **Automatic** starts everyone following on each handoff. **Click to follow** lets each viewer opt in again when the presenter changes. Scrolling or editing a follower pauses that view. **Resume following** returns to the latest shared position.
3. Compare Source, Visual and Rendered with different text sizes, pane widths and A4. Each view follows the same passage. Page breaks, tables and equations can shift the exact line. **Pointers** controls mouse sharing separately.
4. Drag **Smoothing** from 0 to 500 ms to compare instant updates with a smoother remote pointer. The default is 150 ms. Uneven updates can temporarily increase the delay up to 500 ms. Your own mouse stays immediate. Reduced motion turns smoothing off. Over a gap between blocks, the remote arrow stays at its last known position. It disappears when you leave the document or stop moving for three seconds.
5. Under **Layout**, choose [Table](https://recto.md/follow.html?table) or [Equation](https://recto.md/follow.html?equation) for two Rendered panes at 30% and 60% width. Small screens stack them. **Circle table** repeats a gesture. Use **Whole table** for its shape or **Cells** for pointing at a value when columns wrap differently.
6. Point at the numerator or denominator of the equation. The demo tracks the same math symbol in Rendered, A4 and Visual wherever the equation is typeset. Source shows the start of the formula.

## Write together

Edit one Markdown or Quarto file with **up to eight people**. The host connects separately to each guest and forwards edits, selections and pointers. Keep the host tab open so everyone can sync.

Recto remembers your **Display name** in this browser for both hosting and joining. It stays separate from your Git and comment identity. To reset this preference, clear the field and start or join a session.

1. Choose **Write together** in a folder or browser copy and inspect the source. Everyone receives the full file, including YAML, hidden text and code cells, and can keep a copy. All eligible **Image previews** are selected by default. Uncheck **All** or individual figures to keep them private. Other project files, existing comment sidecars and Git access stay private.
2. Select **Create invitation**. Use the share icon to send the ten-minute link privately with AirDrop, Messages or another app your device offers, or choose **Copy invitation**. Your guest chooses a name and clicks **Join**. When pairing for the first time, compare codes by phone or in a separate trusted chat. Anyone with the link can choose a name. Both of you click **Codes match** before the document is shared.
3. Use the person-plus icon (**Invite writer**) for each additional guest. Each invitation reserves one of seven places. Choose **Retry** if pairing is interrupted or **New invitation** if the link expires. Cancel an unused invitation to free its place. The host can remove a guest using the × next to their name.
4. Type in Source or **Visual**. Undo works across both panes for your own edits. Write inline math as `$x^2$` or put display math between lines of `$$`. **Rendered** stays open when you click or select text. Choose **Visual** to edit at that spot. Everyone sees each other’s selections in all three views. The pointer button beside the writers toggles named mouse arrows on text, shared images, rendered table cells and equation symbols. Turning it off keeps text cursors and selections visible.
5. Open **Comments** and select a passage in Source, Visual or Rendered, or place the cursor in an editor. Write a message and choose **Add comment**. A highlight and a margin note identify the passage in Rendered. Use **Reply** and **Send** in the same panel to continue the discussion.
6. The host clicks the save icon (**Review & save**) or presses Ctrl/Cmd+S to review text and new comments together. Later changes wait for the next review. Anyone can **Download source**. **Finish** pauses all connected writers for a final check. A save never commits or publishes. Use **Retry save** after a temporary failure. If the file changed on disk, download the draft and compare versions.

**Present or follow.** Select the broadcast icon (**Present my view**) beside your name. Any writer can present. Others can click the eye beside your name to follow the same passage as you scroll or type. Scroll or edit independently to pause, then click the eye to catch up. Click the broadcast icon again to stop presenting.

Remote pointers move smoothly and hold their last position across gaps. They disappear on exit or after three idle seconds. Your own pointer stays immediate. Reduced motion disables smoothing.

**After a reload**, the host and returning guests should choose the same recovery ID and use fresh invitations. Recto keeps a recovered host copy even after **Finish** in case someone still has offline edits. Delete it from **Write together** when everyone’s work is accounted for.

Everyone uses the usual workspace, including Find, the outline, statistics, resizable panes, export and font controls in **Settings**. The host can privately read other text files, browse earlier versions in **History**, consult citations and check the starting Git status. Earlier project discussions appear in the host’s **Comments** panel marked **Private · Read only**. Finish sharing to reply to those discussions, restore a version, switch documents or branches, or commit.

Shared images are static previews sent over the same encrypted connection as edits. Direct connections automatically send the selected Markdown images and saved Quarto figures. On a relay or an unconfirmed connection, Recto asks the host before sending to each guest if any original or the combined transfer exceeds 20 MB. The prompt shows the actual preview size. The limits are 256 references, 128 MiB per original and 128 MiB of previews in total. If a preview is too large to share, the host can still see the local figure. Reconnecting guests reuse previews they already received. Pasting a new path cannot request files from the host. For full-resolution figures, bibliography files and templates, export from the project after finishing.

The host shares display details for DOI references cited in the starting document. When citation lookups are enabled, the host also resolves DOI and arXiv identifiers added by any writer. Guests see the results without making their own lookups. Ctrl-click or Cmd-click a resolved citation in **Rendered** to open its DOI.

**Trust this device** is optional. If both writers select it when comparing codes, the same browser profiles can recognize each other across projects. Each new document still needs an invitation, host approval and confirmation from both sides. Check the original name if a writer has changed their display name. Choose **Trusted devices → Forget** to require codes again next time. Use this only on private devices.

**Others’ edits** shows additions in the writer’s color and deletions struck through in red in Source and Visual. Hover a mark to see who made it. Each writer can undo their own edits across both panes. **Clear marks** resets only your view. Live edits are already part of the draft, and the marks stay out of saves and downloads.

One-link pairing uses the [pairing Worker](./workers/pairing/README.md). For a static site, use **Pair manually** for each guest and paste their response. Anyone with the longer manual link can see the host’s connection details. Both modes try direct WebRTC with Cloudflare STUN and may expose IP addresses between the host and that guest. A one-link connection can switch to encrypted TURN after the host and guest consent and pass Cloudflare Turnstile. Each relayed connection uses two credentials for up to two hours. Renewal repeats both checks. Other guests can stay direct. Solo editing makes no pairing requests. See [connection, storage and recovery details](./COLLABORATION.md).

## Working with AI agents

Start with [llms.txt](https://recto.md/llms.txt) for links to the editor, example, guide and Node helper. The public website alone gives an agent no access to your project. In browsers with WebMCP, opening a folder or browser copy registers tools for the current tab independently of the folder channel. The inbox tools require the channel. The welcome screen, example and shared editor register no tools.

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

## Search indexing

[robots.txt](https://recto.md/robots.txt) points to the [sitemap](https://recto.md/sitemap.xml). When adding a public page, link it from the site and add its canonical HTTPS URL to `apps/web/public/sitemap.xml`. Keep sign-in callbacks and other utility pages marked `noindex`. Run `pnpm test apps/web/src/discovery.test.ts` to check the list.
