/**
 * The fetch implementation this app hands to the shared client, chosen rather than inherited.
 *
 * The shared transport reads responses incrementally under a size ceiling, so it requires a real
 * `ReadableStream` body. Two implementations are reachable on this runtime and only one of them
 * satisfies that: Expo installs `expo/fetch` as the global `fetch` unless `EXPO_PUBLIC_USE_RN_FETCH`
 * is set, in which case the global is React Native's XHR-backed polyfill, whose `body` is not a
 * stream. Reading the global would therefore make a security- and correctness-relevant dependency a
 * function of an environment variable and of module evaluation order. Importing the implementation
 * directly is the whole point of this file.
 *
 * Expo's `FetchResponse.type` is hard-coded to `'default'`, so the shared transport relies on
 * its 3xx status check to reject redirects on this runtime.
 *
 * `guardAbortableFetch` additionally races `response.text()` against `init.signal` so JSON calls
 * settle promptly even when an iOS body read hangs after a dropped connection (`AR-06`).
 */

import type { FetchLike } from '@raphael/client';
import { fetch as expoFetch } from 'expo/fetch';

const abortError = (): Error => {
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
};

const raceTextWithSignal = (response: Response, signal: AbortSignal): Promise<string> => {
  if (signal.aborted) {
    return Promise.reject(abortError());
  }

  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      reject(abortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });

  // Attach a catch handler so a late rejection from the underlying text() never becomes unhandled.
  const bodyText = response.text();
  bodyText.catch(() => undefined);

  return Promise.race([bodyText, aborted]).finally(() => {
    if (onAbort !== undefined) {
      signal.removeEventListener('abort', onAbort);
    }
  });
};

/**
 * Wraps a `FetchLike` implementation so `response.text()` settles immediately when `init.signal`
 * aborts, preventing hung body reads on iOS after a dropped connection.
 */
export const guardAbortableFetch =
  (base: FetchLike): FetchLike =>
  async (input, init) => {
    const response = await base(input, init);
    const signal = init.signal;
    if (signal === null || signal === undefined) {
      return response;
    }

    return new Proxy(response, {
      get(target, prop) {
        if (prop === 'text') {
          return () => raceTextWithSignal(target, signal);
        }
        const value: unknown = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  };

export const appFetch: FetchLike = guardAbortableFetch(expoFetch);
