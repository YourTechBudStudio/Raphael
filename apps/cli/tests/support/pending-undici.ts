/**
 * The `undici` surface the CLI uses, standing for a connection attempt that never completes. See
 * `pending-connect.ts`.
 */

/** Never dispatches anything: this `fetch` ignores its dispatcher. */
export class Agent {
  readonly options: unknown;
  constructor(options: unknown) {
    this.options = options;
  }
}

export class EnvHttpProxyAgent extends Agent {}

export const fetch = async (_input: unknown, init?: RequestInit): Promise<never> => {
  // The pending attempt, as the system holds it: alive for a minute whatever the caller does.
  setTimeout(() => {}, 60_000);
  return new Promise<never>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });
};
