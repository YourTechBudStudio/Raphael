import { Extension } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { Fragment, Node, type Slice } from '@tiptap/pm/model';
import { Plugin } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';

import { fragmentFromMarkdown } from '../conversion/fragment.ts';
import { insertBlocks } from './insert.ts';

interface Range {
  readonly from: number;
  readonly to: number;
}

/** The part of a clipboard or drag payload read here. This package compiles without DOM types. */
interface Transfer {
  readonly getData: (format: string) => string;
}

/** Whether pasted HTML said nothing about formatting, as when an app wraps plain text in `<p>`. */
const isUnformatted = (slice: Slice): boolean => {
  let plain = true;
  slice.content.descendants((node) => {
    if (node.marks.length > 0 || !['paragraph', 'text', 'hardBreak'].includes(node.type.name)) {
      plain = false;
    }
    return plain;
  });
  return plain;
};

/** The parser trims a paragraph; spaces around text joining a line are part of what was written. */
const restoreEdges = (content: Fragment, text: string): Fragment => {
  let restored = content;
  const { firstChild, lastChild } = content;
  const lead = /^[ \t]*/u.exec(text)?.[0] ?? '';
  const trail = /[ \t]*$/u.exec(text)?.[0] ?? '';
  if (lead !== '' && firstChild?.type.name === 'paragraph') {
    const spaced = Fragment.from(firstChild.type.schema.text(lead)).append(firstChild.content);
    restored = restored.replaceChild(0, firstChild.copy(spaced));
  }
  if (trail !== '' && lastChild?.type.name === 'paragraph') {
    const index = restored.childCount - 1;
    const node = restored.child(index);
    const spaced = node.content.append(Fragment.from(node.type.schema.text(trail)));
    restored = restored.replaceChild(index, node.copy(spaced));
  }
  return restored;
};

/**
 * Inserts `text` as formatting if it holds any Markdown. `false` leaves the document untouched and
 * the text to whatever would have inserted it.
 */
const insertMarkdown = (view: EditorView, text: string, { from, to }: Range): boolean => {
  const { state } = view;
  const $from = state.doc.resolve(from);
  const marks = state.storedMarks ?? $from.marks();
  if ($from.parent.type.spec.code || marks.some((mark) => mark.type.spec.code)) return false;

  // A marker counts only where a line begins: `1986. A year` within a sentence is not a list.
  const lineStart = $from.parent.textBetween(0, $from.parentOffset, '', '\ufffc').trim() === '';
  const inline = !lineStart && !/[\r\n]/u.test(text);
  const document = fragmentFromMarkdown(text, { inline });
  if (document === undefined) return false;

  const { content } = Node.fromJSON(state.schema, document);
  const tr = insertBlocks(
    state.tr,
    from,
    to,
    inline ? content : restoreEdges(content, text),
    marks,
  );
  if (tr === undefined) return false;
  // Its own undo step, and not marked as a paste: upstream paste rules must not read it again.
  view.dispatch(closeHistory(tr).scrollIntoView());
  return true;
};

/**
 * Markdown entering an editor becomes formatting, however it arrives.
 *
 * Upstream rules follow a person typing one character at a time. Text that arrives whole, from the
 * clipboard, a dictation tool or a keyboard, reaches the document by other routes, each covered here:
 *
 * - paste and drop, where rich HTML still wins over the plain text beside it;
 * - `beforeinput`, for whole text committed by a keyboard, the only place several lines of it can be
 *   seen before the browser splits them;
 * - `handleTextInput`, for the same when the browser gave no chance to intercept it;
 * - the end of a composition. Nothing is rewritten while one is in progress, because that breaks the
 *   keyboard's session.
 */
export const MarkdownInput = Extension.create({
  name: 'markdownInput',
  // Ahead of the upstream input rules and paste handlers.
  priority: 1000,

  addProseMirrorPlugins() {
    let plainPaste = false;
    let composedFrom: number | undefined;

    const insertTransfer = (
      view: EditorView,
      transfer: Transfer | null,
      slice: Slice,
      range: Range,
    ): boolean => {
      const asPlain = plainPaste;
      plainPaste = false;
      if (transfer === null || asPlain) return false;
      const text = transfer.getData('text/plain');
      if (text === '' || transfer.getData('vscode-editor-data') !== '') return false;
      const html = transfer.getData('text/html');
      // Our own copies say exactly what they are, and rich HTML says more than its plain text does.
      if (html !== '' && (html.includes('data-pm-slice') || !isUnformatted(slice))) return false;
      return insertMarkdown(view, text, range);
    };

    return [
      new Plugin({
        props: {
          // Only here does ProseMirror say that plain text was asked for. It parses nothing itself.
          clipboardTextParser: (_text, _context, plain) => {
            plainPaste = plain;
            return null as unknown as Slice;
          },
          handlePaste: (view, event, slice) =>
            insertTransfer(view, event.clipboardData, slice, view.state.selection),
          handleDrop: (view, event, slice, moved) => {
            const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
            if (moved || at === null) return false;
            return insertTransfer(view, event.dataTransfer, slice, { from: at.pos, to: at.pos });
          },
          handleTextInput: (view, from, to, text, insert) => {
            if (text.length < 2 || view.composing) return false;
            if (insertMarkdown(view, text, { from, to })) return true;
            // Upstream mark rules assume all but the last character is already in the document. Given
            // whole text they compute positions past its end, and the text is lost. So it is inserted
            // first, and the rules then run on what is there, as they do after a composition.
            view.dispatch(insert());
            const { from: head } = view.state.selection;
            view.someProp('handleTextInput', (run) =>
              run(view, head, head, '', () => view.state.tr),
            );
            return true;
          },
          handleDOMEvents: {
            beforeinput: (view, event) => {
              if (event.inputType !== 'insertText' || !event.cancelable) return false;
              if (!view.editable || view.composing || (event.data ?? '').length < 2) return false;
              if (!insertMarkdown(view, event.data ?? '', view.state.selection)) return false;
              event.preventDefault();
              return true;
            },
            compositionstart: (view) => {
              composedFrom = view.state.selection.from;
              return false;
            },
            compositionend: (view, event) => {
              const from = composedFrom;
              composedFrom = undefined;
              const text = event.data.replace(/\r\n?/gu, '\n');
              if (from === undefined || text.length < 2) return false;
              // After ProseMirror has read the composed text, and before the upstream rules, which
              // wait the same way, reformat part of it.
              setTimeout(() => {
                if (view.isDestroyed || !view.editable || view.composing) return;
                const { empty, head: to } = view.state.selection;
                if (!empty || to < from) return;
                // Only when the document holds exactly what was composed. Anything else, such as a
                // keyboard recomposing a word that was already there, is left alone.
                if (view.state.doc.textBetween(from, to, '\n', '\n') !== text) return;
                insertMarkdown(view, text, { from, to });
              });
              return false;
            },
          },
        },
      }),
    ];
  },
});
