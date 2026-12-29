/**
 * Shallow Node stub for `expo-modules-core` used by tests that import native drivers.
 *
 * Returns a controllable in-memory stub for `RaphaelBackgroundTransfer` so importing
 * `infrastructure/background-transfer/driver.ts` under Node never requires a native runtime.
 */

const createBackgroundTransferStub = () => {
  const listeners = new Set();
  return {
    setCredential: async () => {},
    clearCredential: async () => {},
    enqueue: async () => {},
    cancel: async () => {},
    jobs: async () => '[]',
    acknowledge: async () => {},
    resume: async () => {},
    beginGracePeriod: async () => null,
    endGracePeriod: async () => {},
    addListener: (_eventName, listener) => {
      listeners.add(listener);
      return {
        remove: () => {
          listeners.delete(listener);
        },
      };
    },
  };
};

export const requireNativeModule = (name) => {
  if (name === 'RaphaelBackgroundTransfer') {
    return createBackgroundTransferStub();
  }
  throw new Error(`No Node test stub registered for native module "${name}".`);
};
