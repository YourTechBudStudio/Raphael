/**
 * What an editor needs beyond the schema: the shared extension list, and Markdown read as formatting
 * whenever text enters. Every client that edits a body uses this entry point, so all of them agree on
 * what entering text means.
 *
 * It carries the Markdown parser, which is why it is separate from `@raphael/content/schema`. It holds
 * the import half only, so a browser bundle does not also carry export.
 */

import type { AnyExtension } from '@tiptap/core';

import { contentExtensions } from '../schema/extensions.ts';
import { MarkdownInput } from './markdown-input.ts';

/** Marks whose upstream paste rules are a second, disagreeing reading of the same Markdown. */
const MARKDOWN_MARKS = new Set(['bold', 'italic', 'strike', 'code']);

/** `contentExtensions()` with Markdown input. Contributes no node or mark of its own. */
export const editingExtensions = (): AnyExtension[] => [
  ...contentExtensions().map((extension) =>
    MARKDOWN_MARKS.has(extension.name) ? extension.extend({ addPasteRules: () => [] }) : extension,
  ),
  MarkdownInput,
];
