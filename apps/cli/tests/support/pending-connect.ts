/**
 * Loaded with `--import` before the CLI: the CLI's `fetch` stands for a connection attempt to an
 * address that never accepts. Nothing ever answers, and like a real pending connect, the attempt
 * keeps the event loop alive long after the request was abandoned.
 *
 * The CLI sends through the `undici` package (`modules/connection/dispatcher.ts`), so that is the
 * module replaced here: every import of it resolves to `pending-undici.ts`.
 */

import { registerHooks } from 'node:module';

const stub = new URL('pending-undici.ts', import.meta.url).href;

registerHooks({
  resolve: (specifier, context, nextResolve) =>
    specifier === 'undici' ? { url: stub, shortCircuit: true } : nextResolve(specifier, context),
});
