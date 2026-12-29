/**
 * Writing: the composer for a new note, the editor for anything that exists, Unfinished, and voice
 * capture. The screens write `unsent` rows; `unsent` sends them.
 */

export { VoiceCaptureSheet } from './components/VoiceCaptureSheet';
/** Mounted once, above the screens. It owns one rule: a draft exists before a composer opens. */
export { CreateDock } from './components/CreateDock';
export { CaptureScreen, type CaptureScreenProps } from './components/CaptureScreen';
/** The editor over an existing entity. One screen for notes and containers alike. */
export { EditScreen, type EditScreenProps } from './components/EditScreen';
export { StorageGate } from './components/StorageGate';
export { UnfinishedScreen } from './components/UnfinishedScreen';
/** Temporary: files mock for story #24. */
export { EditorFilesMock } from './components/files-mock/EditorFilesMock';
export { HomeFilesMock } from './components/files-mock/HomeFilesMock';
