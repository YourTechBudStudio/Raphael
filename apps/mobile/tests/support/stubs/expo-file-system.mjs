/**
 * In-memory stub for `expo-file-system` under `node --test`.
 *
 * Tests can inspect or override `mockDownloadHandler` and `mockFiles` to simulate native downloads,
 * late-settling aborts, and cache contents without touching the host filesystem.
 */

export const mockFiles = new Map();
export let mockDownloadHandler = null;

export const setMockDownloadHandler = (handler) => {
  mockDownloadHandler = handler;
};

export const resetMockFileSystem = () => {
  mockFiles.clear();
  mockDownloadHandler = null;
};

const joinUri = (...parts) =>
  parts
    .map((part) => (typeof part === 'string' ? part : part.uri))
    .join('/')
    .replace(/\/+/gu, '/')
    .replace('file:/', 'file:///');

export class Directory {
  constructor(...uris) {
    this.uri = joinUri(...uris);
  }
  get name() {
    const clean = this.uri.replace(/\/+$/u, '');
    return clean.slice(clean.lastIndexOf('/') + 1);
  }
  get exists() {
    const prefix = `${this.uri}/`;
    for (const key of mockFiles.keys()) {
      if (key === this.uri || key.startsWith(prefix)) return true;
    }
    return false;
  }
  create() {
    mockFiles.set(this.uri, { dir: true });
  }
  delete() {
    const prefix = `${this.uri}/`;
    for (const key of [...mockFiles.keys()]) {
      if (key === this.uri || key.startsWith(prefix)) mockFiles.delete(key);
    }
  }
  list() {
    const prefix = `${this.uri}/`;
    const seen = new Map();
    for (const [key, value] of mockFiles.entries()) {
      if (!key.startsWith(prefix)) continue;
      const rest = key.slice(prefix.length);
      const slash = rest.indexOf('/');
      const childName = slash === -1 ? rest : rest.slice(0, slash);
      if (childName === '' || seen.has(childName)) continue;
      const childUri = `${this.uri}/${childName}`;
      const isDir = slash !== -1 || value?.dir === true;
      seen.set(childName, isDir ? new Directory(childUri) : new File(childUri));
    }
    return [...seen.values()];
  }
}

export class File {
  constructor(...uris) {
    this.uri = joinUri(...uris);
  }
  get name() {
    return this.uri.slice(this.uri.lastIndexOf('/') + 1);
  }
  get exists() {
    const entry = mockFiles.get(this.uri);
    return entry !== undefined && entry.dir !== true;
  }
  get size() {
    return mockFiles.get(this.uri)?.size ?? 0;
  }
  get lastModified() {
    return mockFiles.get(this.uri)?.lastModified ?? 0;
  }
  get contentUri() {
    return this.uri.replace(/^file:\/\//u, 'content://studio.yourtechbud.raphael.fileprovider');
  }
  create() {
    mockFiles.set(this.uri, { size: 0, lastModified: Date.now() });
  }
  delete() {
    mockFiles.delete(this.uri);
  }
  async copy(dest) {
    const entry = mockFiles.get(this.uri);
    if (!entry) throw new Error(`Missing source file: ${this.uri}`);
    mockFiles.set(dest.uri, { ...entry, lastModified: Date.now() });
  }
  async move(dest) {
    const entry = mockFiles.get(this.uri);
    if (!entry) throw new Error(`Missing source file: ${this.uri}`);
    mockFiles.set(dest.uri, { ...entry, lastModified: Date.now() });
    mockFiles.delete(this.uri);
  }
  static async downloadFileAsync(url, dest, options) {
    if (mockDownloadHandler !== null) {
      return mockDownloadHandler(url, dest, options);
    }
    mockFiles.set(dest.uri, { size: 128, lastModified: Date.now() });
    return dest;
  }
}

export const Paths = {
  document: new Directory('file:///mock-documents'),
  cache: new Directory('file:///mock-cache'),
};
