/**
 * Safe diagnostic formatting for error-path logs.
 *
 * Keeps enough structured context (`name` and a safe `code` when present, such as Expo
 * `CodedError.code` or an app invariant code) to distinguish failure causes without ever emitting
 * raw `message` text, file paths, user filenames, URLs, note content, or credentials.
 */

const SAFE_CODE = /^[A-Za-z0-9._:-]{1,64}$/u;

export const codedError = (message: string, code: string): Error & { readonly code: string } =>
  Object.assign(new Error(message), { code });

export const describeError = (cause: unknown): string => {
  const name = cause instanceof Error && cause.name.length > 0 ? cause.name : 'unknown';

  if (typeof cause === 'object' && cause !== null && 'code' in cause) {
    const rawCode = (cause as { readonly code?: unknown }).code;
    const code =
      typeof rawCode === 'string'
        ? rawCode
        : typeof rawCode === 'number' && Number.isFinite(rawCode)
          ? String(rawCode)
          : null;

    if (code !== null && SAFE_CODE.test(code)) {
      return `${name} (${code})`;
    }
  }

  return name;
};
