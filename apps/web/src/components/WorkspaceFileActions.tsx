import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FilePlus2, Upload, X } from 'lucide-react';

interface Props {
  project: string;
  suggestedPath: string;
  add(input: string | File[]): Promise<void>;
  reportError(error: unknown): void;
}

export function WorkspaceFileActions({ project, suggestedPath, add, reportError }: Props) {
  const upload = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const path = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(input: string | File[]) {
    if (busy || !input.length) return;
    setBusy(true);
    setError('');
    try {
      await add(input);
      if (typeof input === 'string') dialog.current?.close();
    } catch (cause) {
      if (typeof input === 'string') setError(cause instanceof Error ? cause.message : String(cause));
      else reportError(cause);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        title="New file"
        aria-label="New file"
        disabled={busy}
        onClick={() => {
          setError('');
          dialog.current?.showModal();
          if (path.current) {
            path.current.value = suggestedPath;
            path.current.focus();
            path.current.setSelectionRange(0, suggestedPath.lastIndexOf('.'));
          }
        }}
      >
        <FilePlus2 size={15} />
      </button>
      <button
        title="Add files to project folder"
        aria-label="Add files"
        disabled={busy}
        onClick={() => upload.current?.click()}
      >
        <Upload size={15} />
      </button>
      <input
        ref={upload}
        hidden
        type="file"
        multiple
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          void submit(files);
        }}
      />
      {createPortal(
        <dialog
          className="commit-dialog"
          ref={dialog}
          aria-labelledby="new-file-heading"
          onCancel={(event) => {
            if (busy) event.preventDefault();
          }}
        >
          <header>
            <span className="commit-dialog-icon">
              <FilePlus2 size={18} />
            </span>
            <div>
              <h2 id="new-file-heading">New file</h2>
              <p>{project}</p>
            </div>
            <button
              className="dialog-close"
              disabled={busy}
              aria-label="Close new file dialog"
              onClick={() => dialog.current?.close()}
            >
              <X size={17} />
            </button>
          </header>
          <div className="commit-dialog-form">
            <label className="field">
              <span>File path</span>
              <input
                ref={path}
                disabled={busy}
                spellCheck={false}
                autoComplete="off"
                placeholder="chapters/methods.qmd"
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing)
                    void submit(event.currentTarget.value.trim());
                }}
              />
            </label>
            <p className="new-file-help">
              Use a path like <code>chapters/methods.qmd</code> to create folders inside the project.
            </p>
            {error && (
              <p className="new-file-error" role="alert">
                {error}
              </p>
            )}
          </div>
          <footer>
            <button disabled={busy} onClick={() => dialog.current?.close()}>
              Cancel
            </button>
            <button className="primary" disabled={busy} onClick={() => void submit(path.current!.value.trim())}>
              Create file
            </button>
          </footer>
        </dialog>,
        document.body,
      )}
    </>
  );
}
