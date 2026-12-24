// @vitest-environment jsdom
import { act, createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { button, click, element, mountUi } from '../../test/ui-test-utils.js';
import { RelayCheck } from './RelayCheck.js';

const challenge = '8107735d-96c8-4210-a5a2-f2fb8d981691';
function setup() {
  const submitRelay = vi.fn((_id: string, token: unknown) => typeof token === 'string' && token.length > 0);
  const { host, render } = mountUi(createElement(RelayCheck, { challenge, transport: { submitRelay } }));
  const frame = () => element<HTMLIFrameElement>(host, 'iframe');
  const message = (overrides: MessageEventInit = {}) =>
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: location.origin,
          source: frame().contentWindow,
          data: { type: 'recto-relay-check', challenge, token: 'one-use-value' },
          ...overrides,
        }),
      );
    });
  return { host, frame, message, submitRelay, render };
}

afterEach(() => vi.useRealTimers());

it('accepts a single message from the same-origin verification frame with the matching challenge', () => {
  const { host, frame, message, submitRelay } = setup();
  expect(frame().src).toBe(new URL('api/pair/verify#' + challenge, location.href).href);
  expect(frame().getAttribute('referrerpolicy')).toBe('no-referrer');
  message({ origin: 'https://example.invalid' });
  message({ source: window });
  message({ source: null });
  message({ data: null });
  message({ data: { type: 'unrelated', challenge, token: 'bad' } });
  message({ data: { type: 'recto-relay-check', challenge: 'old', token: 'bad' } });
  expect(submitRelay).not.toHaveBeenCalled();
  message();
  message();
  expect(submitRelay).toHaveBeenCalledExactlyOnceWith(challenge, 'one-use-value');
  expect(host.innerHTML).not.toContain('one-use-value');
});

it('offers a fresh frame after a missing token or timeout and ignores abandoned windows', () => {
  vi.useFakeTimers();
  const { host, frame, message, submitRelay, render } = setup();
  const abandoned = frame().contentWindow;
  message({ data: { type: 'recto-relay-check', challenge } });
  expect(host.querySelector('iframe')).toBeNull();
  expect(host.querySelector('[role=alert]')).toBeTruthy();
  click(button(host, 'Retry verification'));
  expect(frame().contentWindow).not.toBe(abandoned);
  submitRelay.mockClear();
  message({ source: abandoned });
  act(() => {
    vi.advanceTimersByTime(120_000);
  });
  expect(host.querySelector('iframe')).toBeNull();
  click(button(host, 'Retry verification'));
  const current = frame().contentWindow;
  render(createElement('p', null, 'Cancelled'));
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: location.origin,
        source: current,
        data: { type: 'recto-relay-check', challenge, token: 'stale' },
      }),
    );
  });
  expect(submitRelay).not.toHaveBeenCalled();
});
