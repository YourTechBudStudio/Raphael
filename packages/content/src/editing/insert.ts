import { Fragment, type Mark, type Node, type ResolvedPos } from '@tiptap/pm/model';
import { Selection, TextSelection, type Transaction } from '@tiptap/pm/state';

/** Adds the marks at the cursor, except where the text already carries its own of that type. */
const withMarks = (content: Fragment, marks: readonly Mark[]): Fragment => {
  const nodes: Node[] = [];
  content.forEach((node) => {
    let own = node.marks;
    for (const mark of marks) if (mark.type.isInSet(own) === undefined) own = mark.addToSet(own);
    nodes.push(node.mark(own));
  });
  return Fragment.from(nodes);
};

const childrenOf = (node: Node | Fragment): Node[] => {
  const nodes: Node[] = [];
  node.forEach((child) => nodes.push(child));
  return nodes;
};

/** `replaceWith` and `copy` check nothing below the direct children, so built nodes are checked here. */
const isValid = (nodes: Fragment): boolean => {
  try {
    nodes.forEach((node) => node.check());
    return true;
  } catch {
    return false;
  }
};

/** Whether the last thing in `node`, however deeply nested, is a rule. */
const endsInRule = (node: Node | null | undefined): boolean =>
  node != null && (node.type.name === 'horizontalRule' || endsInRule(node.lastChild));

/**
 * Puts the cursor at the end of what was inserted, which finishes at `end`.
 *
 * A rule holds no text, so looking back from one selects it and the next key would replace it. The
 * cursor then goes to the text that follows instead, which the callers make sure exists.
 */
const placeCursor = (tr: Transaction, end: number, afterRule: boolean): Transaction => {
  const $end = tr.doc.resolve(end);
  const following = afterRule ? Selection.findFrom($end, 1, true) : null;
  return tr.setSelection(following ?? Selection.near($end, -1));
};

/** Pasting a list inside a list of the same kind adds items to it rather than nesting a second one. */
const insertItems = (tr: Transaction, $at: ResolvedPos, list: Node): Transaction | undefined => {
  const item = $at.node(-1);
  const index = $at.index(-1);
  const siblings = childrenOf(item);
  const leading = siblings.slice(0, index);
  const following = siblings.slice(index + 1);
  const before = $at.parent.content.cut(0, $at.parentOffset);
  const after = $at.parent.content.cut($at.parentOffset);

  const items = childrenOf(list);
  const tail: Node[] = [];
  let trailing = following;
  if (after.size > 0) {
    // An item must open with a paragraph, so a heading split off by the cursor goes under an empty one.
    const split = $at.parent.copy(after);
    const paragraph = item.child(0);
    const opening = split.type === paragraph.type ? [] : [paragraph.copy(Fragment.empty)];
    tail.push(item.copy(Fragment.from([...opening, split, ...following])));
    trailing = [];
  }
  const head: Node[] = [];
  if (before.size > 0 || leading.length > 0) {
    const kept = before.size > 0 ? [$at.parent.copy(before)] : [];
    head.push(item.copy(Fragment.from([...leading, ...kept, ...trailing])));
  } else if (trailing.length > 0) {
    const last = items.pop();
    if (last !== undefined) items.push(last.copy(last.content.append(Fragment.from(trailing))));
  }

  const final = items.at(-1);
  const afterRule = endsInRule(final);
  if (afterRule && final !== undefined && tail.length === 0) {
    items[items.length - 1] = final.copy(
      final.content.addToEnd(item.child(0).copy(Fragment.empty)),
    );
  }

  const start = $at.before(-1);
  const inserted = Fragment.from([...head, ...items]);
  const replacement = inserted.append(Fragment.from(tail));
  if (!isValid(replacement)) return undefined;
  tr.replaceWith(start, $at.after(-1), replacement);
  return placeCursor(tr, start + inserted.size, afterRule && tail.length > 0);
};

/**
 * Replaces `from`–`to` with converted blocks, leaving the cursor after them.
 *
 * A paragraph at either edge joins the line it lands on; any other block stands on its own, so a
 * list pasted after a sentence does not lose its first item to that sentence. Returns `undefined`
 * where the content does not fit, and the caller falls back to inserting text.
 */
export const insertBlocks = (
  tr: Transaction,
  from: number,
  to: number,
  content: Fragment,
  marks: readonly Mark[],
): Transaction | undefined => {
  if (from < to) tr.delete(from, to);
  let $at = tr.doc.resolve(tr.mapping.map(from));
  if (!$at.parent.isTextblock) $at = Selection.near($at).$from;
  if (!$at.parent.isTextblock || $at.parent.type.spec.code) return undefined;

  const nodes = childrenOf(content);
  const first = nodes[0];
  if (first === undefined) return undefined;
  const isParagraph = (node: Node | undefined): node is Node => node?.type.name === 'paragraph';

  if (nodes.length === 1 && isParagraph(first)) {
    const inline = withMarks(first.content, marks);
    tr.replaceWith($at.pos, $at.pos, inline);
    tr.setSelection(TextSelection.create(tr.doc, $at.pos + inline.size));
    // What is written next carries the marks the cursor had, not those of the text just inserted.
    return tr.setStoredMarks(marks);
  }

  if (
    nodes.length === 1 &&
    $at.depth >= 3 &&
    $at.node(-1).type.name === 'listItem' &&
    $at.node(-2).type === first.type
  ) {
    return insertItems(tr, $at, first);
  }

  const block = $at.parent;
  const before = block.content.cut(0, $at.parentOffset);
  const after = block.content.cut($at.parentOffset);
  if (before.size > 0) {
    if (isParagraph(first)) nodes[0] = block.copy(before.append(first.content));
    else nodes.unshift(block.copy(before));
  }

  // How far the cursor sits from the end of everything inserted: past what followed it.
  let rest = 0;
  const last = nodes.at(-1);
  const afterRule = endsInRule(last);
  if (after.size > 0) {
    if (isParagraph(last)) {
      nodes[nodes.length - 1] = last.copy(last.content.append(after));
      rest = after.size + 1;
    } else {
      // Still the block it was: splitting a heading must not demote text nobody selected.
      const remainder = block.copy(after);
      nodes.push(remainder);
      rest = remainder.nodeSize;
    }
  } else if (afterRule) {
    const empty = tr.doc.type.schema.nodes['paragraph']?.create();
    if (empty !== undefined) nodes.push(empty);
  }

  const container = $at.node(-1);
  const index = $at.index(-1);
  const fits = () => container.canReplace(index, index + 1, Fragment.from(nodes));
  // A list item must open with a paragraph, so another kind of block goes under an empty one.
  if (!fits()) nodes.unshift(block.copy(Fragment.empty));
  if (!fits()) return undefined;

  const start = $at.before();
  const inserted = Fragment.from(nodes);
  if (!isValid(inserted)) return undefined;
  tr.replaceWith(start, $at.after(), inserted);
  return placeCursor(tr, start + inserted.size - rest, afterRule && rest > 0);
};
