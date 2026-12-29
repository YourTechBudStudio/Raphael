import { Either } from 'effect';
import type { Token } from 'markdown-it';

import type { CanonicalDocument } from '../index.ts';
import { canonicalizeDocument } from '../schema/canonicalize.ts';
import {
  convertInline,
  convertTokens,
  type ConversionPolicy,
  type Degraded,
  type MutableNode,
} from './import.ts';
import { tokenizeFragment } from './parser.ts';

const FRAGMENT_POLICY: ConversionPolicy = { softBreak: 'hardBreak', emptyLink: 'source' };

/** Tokens ordinary writing produces. An image is here because it is kept as its own source. */
const PLAIN_TOKENS = new Set([
  'paragraph_open',
  'paragraph_close',
  'text',
  'softbreak',
  'hardbreak',
  'image',
]);

/** Whether the author wrote any Markdown. A bare address is a link, but it is not Markdown. */
const isFormatted = (tokens: readonly Token[]): boolean =>
  tokens.some((token) =>
    token.type === 'inline'
      ? isFormatted(token.children ?? [])
      : !PLAIN_TOKENS.has(token.type) && token.markup !== 'linkify',
  );

/** `- ` or a lone `#` is a marker still waiting for its text, not formatting to apply. */
const hasContent = (node: MutableNode): boolean =>
  node.type === 'horizontalRule' ||
  (node.text ?? '').trim() !== '' ||
  (node.content ?? []).some(hasContent);

export interface FragmentOptions {
  /** The text continues a line, so only inline Markdown can apply to it. */
  readonly inline: boolean;
}

/**
 * Reads text entering an editor as Markdown.
 *
 * Returns `undefined` when there is nothing to format, including when conversion fails: the caller
 * then inserts the text exactly as it would have, so ordinary writing never passes through a
 * Markdown parser's idea of whitespace, escapes and line breaks.
 */
export const fragmentFromMarkdown = (
  text: string,
  { inline }: FragmentOptions,
): CanonicalDocument | undefined => {
  const parsed = tokenizeFragment(text.replace(/\r\n?/gu, '\n'), inline);
  if (Either.isLeft(parsed)) return undefined;
  const { tokens, source } = parsed.right;
  if (!isFormatted(tokens)) return undefined;

  const degraded: Degraded = new Set();
  const document: MutableNode = inline
    ? {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: tokens.flatMap((token) => convertInline(token, degraded, FRAGMENT_POLICY)),
          },
        ],
      }
    : convertTokens(tokens, source, degraded, FRAGMENT_POLICY);
  if (!hasContent(document)) return undefined;

  return Either.getOrUndefined(canonicalizeDocument(document));
};
