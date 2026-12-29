/**
 * Platform-neutral file ports for staging, disposable caches, picking, and platform viewing.
 *
 * No native package is imported here so pure tests and web builds can depend on these contracts
 * without pulling in `expo-file-system`, pickers, or `@react-native-documents/viewer`.
 */

export interface PickedAsset {
  readonly uri: string;
  readonly fileName: string | null;
  readonly mediaType: string | null;
  readonly sizeBytes: number | null;
}

export type PickOutcome =
  | { readonly kind: 'picked'; readonly assets: readonly PickedAsset[] }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'permission_denied'; readonly source: 'camera' | 'photos' }
  | { readonly kind: 'unavailable'; readonly message: string }
  | { readonly kind: 'failed'; readonly message: string };

export type ViewOutcome =
  | { readonly kind: 'opened' }
  | { readonly kind: 'dismissed' }
  | { readonly kind: 'unopenable' }
  | { readonly kind: 'failed'; readonly message: string };

export interface StagingDirectoryPort {
  /** Copies `sourceUri` into `<Paths.document>/raphael-staging/<stagingKey>`, creating parent dir. Returns real disk byte length. */
  copyToStaging(sourceUri: string, stagingKey: string): Promise<{ readonly sizeBytes: number }>;
  /** Resolves `<Paths.document>/raphael-staging/<stagingKey>` dynamically against the current documents directory. */
  resolveStagingUri(stagingKey: string): string;
  existsInStaging(stagingKey: string): Promise<boolean>;
  /** Idempotently deletes `<stagingKey>` and its containing `<attachmentId>` directory. */
  removeFromStaging(stagingKey: string): Promise<void>;
  /** Lists top-level `<attachmentId>` directory names under `raphael-staging/` for startup orphan sweeping. */
  listStagingIds(): Promise<readonly string[]>;
  removeStagingId(id: string): Promise<void>;
  clearStaging(): Promise<void>;
}

export interface OpenCachePort {
  /** Creates `<Paths.cache>/raphael-open/<openId>/` and returns a temporary destination inside it. */
  prepareEntry(cacheKey: string): Promise<{ readonly temporaryUri: string }>;
  /** Checks the byte count, then renames to the display name. Deletes the entry and rejects on a mismatch. */
  commitEntry(cacheKey: string, expectedBytes: number): Promise<{ readonly fileUri: string }>;
  discardEntry(cacheKey: string): Promise<void>;
  /** Evicts oldest `<openId>` entries (by `lastModified`) until total bytes <= `maxBytes`, never deleting `keepEntryId`. */
  evictCacheOver(maxBytes: number, keepEntryId?: string): Promise<void>;
  clearCache(): Promise<void>;
}

export interface PreviewCachePort {
  /** Ensures `<Paths.cache>/raphael-previews/` exists and returns a unique temporary destination inside it. */
  prepareEntry(fileId: number): Promise<{ readonly temporaryUri: string }>;
  /** Verifies the temporary file is non-empty and renames it to `<fileId>.jpg`. Deletes the temporary file on failure. */
  commitEntry(fileId: number, temporaryUri: string): Promise<{ readonly fileUri: string }>;
  discardTemporary(temporaryUri: string): Promise<void>;
  /** Returns the cached local URI for `<fileId>.jpg` if it exists and is non-empty, or null. */
  getCachedUri(fileId: number): Promise<string | null>;
  /** Evicts oldest preview files (by `lastModified`) until total bytes <= `maxBytes`, never deleting IDs in `keepFileIds`. */
  evictCacheOver(maxBytes: number, keepFileIds?: ReadonlySet<number>): Promise<void>;
  clearCache(): Promise<void>;
}

export interface FilePickerPort {
  pickFromCamera(): Promise<PickOutcome>;
  pickFromPhotos(options: { readonly multiple: boolean }): Promise<PickOutcome>;
  pickFromFiles(options: { readonly multiple: boolean }): Promise<PickOutcome>;
}

export interface PlatformViewerPort {
  openDocument(input: {
    readonly fileUri: string;
    readonly fileName: string;
    readonly mediaType: string;
  }): Promise<ViewOutcome>;
  /** iOS only: offers the file to other apps through the system share sheet. */
  openIn(fileUri: string): Promise<ViewOutcome>;
}
