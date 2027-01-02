/**
 * The HTTP stack every remote request goes through: the `undici` package's `fetch`, with one
 * dispatcher whose native timers never fire before the client's own deadlines.
 *
 * Node's global `fetch` bundles the same Undici, but with a 300-second `headersTimeout` that would
 * end an upload's wait for a slow finalization (up to `UPLOAD_ANSWER_WAIT_MS`) before the client's
 * deadline does, and no application timer can extend it. So the CLI brings the package, pinned to
 * the release Node bundles, and gives it a dispatcher of its own: `headersTimeout` at the upload
 * answer wait, and no `bodyTimeout`, since the transfer's inactivity deadline already bounds a stalled
 * body. JSON requests take the same dispatcher; their whole-exchange deadline of at most 120 seconds
 * fires long before either native timer.
 *
 * Routing follows Node's own opt-in proxy support, so switching away from the global `fetch` changes
 * no request's route. See `proxyEnvironment`.
 *
 * Undici is imported on the first request, never at load: help and version must not pay for it.
 */

import http from 'node:http';

import { UPLOAD_ANSWER_WAIT_MS, type FetchLike } from '@raphael/client';
import type { Dispatcher } from 'undici';

type Undici = typeof import('undici');

let undici: Promise<Undici> | undefined;
/**
 * Undici is CommonJS. Node's import of it carries `module.exports` both as `default` and as named
 * exports, but the packaged bundle's dynamic import of a CommonJS chunk carries it only as `default`,
 * so `default` is what is read, with the namespace for a module that has none.
 */
const loadUndici = (): Promise<Undici> =>
  (undici ??= import('undici').then(
    (module) => (module as unknown as { readonly default?: Undici }).default ?? module,
  ));

/**
 * The environment Node's built-in proxy support resolved at startup, or `undefined` when that support
 * is off.
 *
 * This is Node's own decision rather than a reading of its inputs: `NODE_USE_ENV_PROXY`,
 * `--use-env-proxy` and `NODE_OPTIONS` combine in ways (`--no-use-env-proxy` overrides the variable)
 * that only Node resolves exactly. Node sets `http.globalAgent.options.proxyEnv` when the support is
 * on and leaves it unset otherwise.
 *
 * Node added `proxyEnv` in 24.5, which is why that is the oldest version the CLI supports. The value
 * is the live `process.env`, not a copy. The dispatcher reads it once, when it
 * is built for the first request, so the effective snapshot is the environment at that moment. The
 * CLI never changes its own environment, so that is the environment it started with.
 */
const proxyEnvironment = (): Readonly<Record<string, string | undefined>> | undefined =>
  (http.globalAgent as unknown as { options: { proxyEnv?: Record<string, string | undefined> } })
    .options.proxyEnv;

/**
 * Build a dispatcher. With proxy support on, an `EnvHttpProxyAgent` from exactly the values Node
 * captured, lowercase before uppercase as Node's own agent reads them; an empty string where none is
 * set, so the agent never falls back to reading `process.env` itself. A plain `Agent` otherwise.
 */
const build = async (headersTimeout: number): Promise<Dispatcher> => {
  const { Agent, EnvHttpProxyAgent } = await loadUndici();
  const timers = { headersTimeout, bodyTimeout: 0 };
  const environment = proxyEnvironment();
  if (environment === undefined) return new Agent(timers);
  return new EnvHttpProxyAgent({
    ...timers,
    httpProxy: environment.http_proxy ?? environment.HTTP_PROXY ?? '',
    httpsProxy: environment.https_proxy ?? environment.HTTPS_PROXY ?? '',
    noProxy: environment.no_proxy ?? environment.NO_PROXY ?? '',
  });
};

let shared: Promise<Dispatcher> | undefined;

/**
 * The one dispatcher every request uses, built once per process on first use. The promise is what is
 * kept, so concurrent first requests share one build.
 *
 * `headersTimeoutMs` exists for tests that must observe the native cutoff. Passing it builds a
 * separate dispatcher and never replaces the shared one.
 */
export const dispatcherFor = (headersTimeoutMs?: number): Promise<Dispatcher> =>
  headersTimeoutMs === undefined
    ? (shared ??= build(UPLOAD_ANSWER_WAIT_MS))
    : build(headersTimeoutMs);

/**
 * A `fetch` for the client's transport: Undici's own, through the dispatcher. A failed import or build
 * rejects the request it was for; there is no fallback to the global `fetch`, whose timers are the
 * problem this module exists to avoid.
 */
export const dispatchedFetch = (headersTimeoutMs?: number): FetchLike => {
  let own: Promise<Dispatcher> | undefined;
  const dispatcher = (): Promise<Dispatcher> =>
    headersTimeoutMs === undefined ? dispatcherFor() : (own ??= dispatcherFor(headersTimeoutMs));
  return async (input, init) => {
    const [{ fetch }, chosen] = await Promise.all([loadUndici(), dispatcher()]);
    return fetch(input, {
      ...(init as unknown as Parameters<Undici['fetch']>[1]),
      dispatcher: chosen,
    }) as unknown as Promise<Response>;
  };
};
