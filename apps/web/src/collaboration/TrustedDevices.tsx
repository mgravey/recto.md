import { useEffect, useRef, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { forgetDevice, listDevices, type TrustedDevice } from './trusted-devices.js';

export function TrustedDevices() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        className="device-manager icon-action"
        title="Trusted devices"
        aria-label="Trusted devices"
        onClick={() => setOpen(true)}
      >
        <ShieldCheck />
      </button>
      {open && <DeviceList close={() => setOpen(false)} />}
    </>
  );
}

function DeviceList({ close }: { close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [devices, setDevices] = useState<TrustedDevice[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function refresh(forget?: string) {
    setBusy(true);
    setError('');
    try {
      if (forget) await forgetDevice(forget);
      setDevices(await listDevices());
    } catch {
      setError('Could not access trusted devices. Check browser storage and try again.');
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    void refresh();
    return () => node.close();
  }, []);
  return (
    <dialog
      className="together-card together-review trusted-devices"
      ref={dialog}
      aria-label="Trusted devices"
      onCancel={close}
    >
      <h2>Trusted devices</h2>
      <p>
        These browsers can pair with this browser across projects without comparing codes again. Each document still
        needs an invitation and approval.
      </p>
      <p className="together-note">
        Forget a device to require a new code next time. To end its current access, remove the writer or leave the
        session.
      </p>
      {!busy && !error && !devices.length && <p>No trusted devices in this browser.</p>}
      {devices.map((d) => (
        <div className="together-actions" key={d.id}>
          <strong>
            <bdi>{d.name}</bdi>
          </strong>
          <time>{new Date(d.created).toLocaleString()}</time>
          <button disabled={busy} aria-label={'Forget ' + d.name} onClick={() => void refresh(d.id)}>
            Forget
          </button>
        </div>
      ))}
      {error && <p role="alert">{error}</p>}
      <div className="together-actions">
        <button className="primary" onClick={close}>
          Done
        </button>
      </div>
    </dialog>
  );
}
