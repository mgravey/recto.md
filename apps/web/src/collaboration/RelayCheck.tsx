import { useLayoutEffect, useRef, useState } from 'react';
import type { PairTransport } from './transport.js';

interface Props {
  challenge: string;
  transport: Pick<PairTransport, 'submitRelay'>;
}

/** Only the Worker page loads Turnstile. The editor passes it a per-socket challenge. */
export function RelayCheck({ challenge, transport }: Props) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [failed, setFailed] = useState(false);
  const url = new URL('api/pair/verify', window.location.href);
  url.hash = challenge;
  useLayoutEffect(() => {
    if (failed) return;
    const timer = window.setTimeout(() => {
      stop();
      setFailed(true);
    }, 120_000);
    function stop() {
      window.clearTimeout(timer);
      window.removeEventListener('message', receive);
    }
    function receive(event: MessageEvent) {
      const source = frame.current?.contentWindow;
      if (!source || event.source !== source || event.origin !== window.location.origin) return;
      if (event.data?.type !== 'recto-relay-check' || event.data.challenge !== challenge) return;
      stop();
      if (!transport.submitRelay(challenge, event.data.token)) setFailed(true);
    }
    window.addEventListener('message', receive);
    return stop;
  }, [challenge, failed, transport]);

  if (failed)
    return (
      <>
        <p role="alert">Cloudflare could not verify this browser or the check timed out.</p>
        <button onClick={() => setFailed(false)}>Retry verification</button>
      </>
    );

  return (
    <>
      <p role="status">Both writers agreed. Complete the Cloudflare check to use the encrypted relay.</p>
      <iframe
        ref={frame}
        title="Verify encrypted relay access"
        src={url.href}
        referrerPolicy="no-referrer"
        width="320"
        height="150"
        style={{ maxWidth: '100%', border: 0 }}
      />
    </>
  );
}
