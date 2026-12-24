// The waiting tab owns the verifier. Never put an access token in a URL or in browser storage.
const params = new URLSearchParams(location.search);
history.replaceState(null, '', location.pathname);
const state = params.get('state');
if (state && /^[a-f0-9]{64}$/.test(state)) {
  const callback = new URL(location.href);
  if (params.has('server')) callback.searchParams.set('server', params.get('server'));
  const channel = new BroadcastChannel('recto-oauth-' + state);
  channel.postMessage({ state, callback: callback.href, code: params.get('code'), error: params.get('error') });
  channel.close();
  window.close();
}
