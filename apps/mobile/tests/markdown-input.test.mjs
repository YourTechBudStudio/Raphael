/**
 * Markdown entering the editor, through the production runtime and the snapshot native would save.
 *
 * The behaviour belongs to `@raphael/content/editing`; it is driven here because this is where a real
 * editor and a simulated DOM already are. What a phone's keyboard actually sends is device evidence.
 */

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';

import { installDom } from './support/browser-dom.mjs';

const dom = installDom();
after(() => dom.teardown());

const { createEditorRuntime } = await import('../src/modules/editor/webview/runtime.ts');

const text = (value, ...marks) => ({
  type: 'text',
  text: value,
  ...(marks.length > 0 ? { marks: marks.map((type) => ({ type })) } : {}),
});
const p = (...content) => ({
  type: 'paragraph',
  ...(content.length > 0
    ? { content: content.map((node) => (typeof node === 'string' ? text(node) : node)) }
    : {}),
});
const li = (...content) => ({ type: 'listItem', content });
const ul = (...items) => ({ type: 'bulletList', content: items });
const doc = (...content) => ({ type: 'doc', content });

/** Block structure, marks and text. Empty paragraphs are shown, because leaving one is a defect. */
const outline = (node) => {
  const kids = (node.content ?? []).map(outline);
  if (node.type === 'doc') return kids.join(' | ');
  if (node.type === 'text') {
    return (node.marks ?? []).reduce(
      (value, mark) => `<${mark.type}${mark.attrs?.href ? ` ${mark.attrs.href}` : ''}>${value}</>`,
      node.text,
    );
  }
  if (node.type === 'hardBreak') return '/';
  const name = { paragraph: 'p', heading: `h${node.attrs?.level}`, bulletList: 'ul' }[node.type];
  return `${name ?? { orderedList: 'ol', listItem: 'li' }[node.type] ?? node.type}(${kids.join('')})`;
};

const open = (document = doc(p()), selection) => {
  const element = dom.window.document.createElement('div');
  dom.window.document.body.append(element);
  const sent = [];
  const runtime = createEditorRuntime({
    element,
    post: (raw) => sent.push(JSON.parse(raw)),
    payloadDigest: 'sha256-test',
  });
  const send = (message) => runtime.receive(JSON.stringify({ sessionId: 1, ...message }));
  send({ type: 'init', document, editable: true });
  if (selection !== undefined) runtime.editor.commands.setTextSelection(selection);
  const { view } = runtime.editor;
  const event = (type, fields) => {
    const made = new dom.window.Event(type, { bubbles: true, cancelable: true });
    for (const [name, value] of Object.entries(fields))
      Object.defineProperty(made, name, { value });
    view.dom.dispatchEvent(made);
    return made;
  };
  const transfer = (data) => ({
    types: Object.keys(data),
    files: [],
    items: [],
    getData: (type) => data[type] ?? '',
  });

  return {
    editor: runtime.editor,
    paste: (data) =>
      event('paste', {
        clipboardData: transfer(typeof data === 'string' ? { 'text/plain': data } : data),
      }),
    drop: (data, pos) => {
      view.posAtCoords = () => ({ pos, inside: -1 });
      return event('drop', { dataTransfer: transfer(data), clientX: 0, clientY: 0 });
    },
    commit: (data) => event('beforeinput', { inputType: 'insertText', data }),
    /** What ProseMirror does with text it finds already typed into the page. */
    input: (value) => {
      const { from, to } = view.state.selection;
      const insert = () => view.state.tr.insertText(value, from, to);
      if (!view.someProp('handleTextInput', (run) => run(view, from, to, value, insert))) {
        view.dispatch(insert());
      }
    },
    event,
    saved: () => {
      send({ type: 'requestSnapshot', requestId: 1 });
      const answer = sent.findLast((message) => message.requestId === 1);
      assert.equal(answer.type, 'snapshot', JSON.stringify(answer));
      return outline(answer.document);
    },
    close: () => {
      runtime.destroy();
      element.remove();
    },
  };
};

const afterwards = (act, document, selection) => {
  const session = open(document, selection);
  try {
    act(session);
    return session.saved();
  } finally {
    session.close();
  }
};
const pasted = (data, document, selection) =>
  afterwards((session) => session.paste(data), document, selection);

describe('pasting Markdown', () => {
  const cases = [
    ['bullets', '- alpha\n- beta', 'ul(li(p(alpha))li(p(beta)))'],
    ['Windows line endings', '* alpha\r\n* beta', 'ul(li(p(alpha))li(p(beta)))'],
    ['nested bullets', '- alpha\n  - beta', 'ul(li(p(alpha)ul(li(p(beta)))))'],
    ['numbers with bold', '1. **alpha**\n2. beta', 'ol(li(p(<bold>alpha</>))li(p(beta)))'],
    ['a heading', '## alpha', 'h2(alpha)'],
    ['a quote', '> alpha', 'blockquote(p(alpha))'],
    ['code', '```js\nalpha\n```', 'codeBlock(alpha)'],
    ['a rule', 'a\n\n---\n\nb', 'p(a) | horizontalRule() | p(b)'],
    [
      'inline marks and a link',
      '**a** *b* ~~c~~ `d` [e](https://example.com/e)',
      'p(<bold>a</> <italic>b</> <strike>c</> <code>d</> <link https://example.com/e>e</>)',
    ],
    ['lines beside formatting', 'one\ntwo\n\n- a', 'p(one/two) | ul(li(p(a)))'],
  ];
  for (const [name, markdown, expected] of cases) {
    it(name, () => assert.equal(pasted(markdown), expected));
  }

  it('leaves ordinary text alone', () => {
    assert.equal(pasted('line one\nline two'), 'p(line one) | p(line two)');
    assert.equal(pasted('C:\\_dir\\*.txt &amp; x'), 'p(C:\\_dir\\*.txt &amp; x)');
    assert.equal(
      pasted('https://example.com/__init__.py'),
      'p(<link https://example.com/__init__.py>https://example.com/__init__.py</>)',
    );
  });

  it('never makes a list that cannot be saved', () => {
    assert.equal(pasted('A. Smith'), 'p(A. Smith)');
    assert.equal(
      pasted({ 'text/html': '<ol type="a" start="-2"><li>x</li></ol>', 'text/plain': 'x' }),
      'ol(li(p(x)))',
    );
  });

  it('prefers rich HTML, and ignores HTML that only wraps the text', () => {
    const wrapped = { 'text/plain': '- a', 'text/html': '<p>- a</p>' };
    assert.equal(pasted(wrapped), 'ul(li(p(a)))');
    const rich = { 'text/plain': '- a', 'text/html': '<h1>a</h1>' };
    assert.equal(pasted(rich), 'h1(a)');
    const own = { 'text/plain': '- a', 'text/html': '<p data-pm-slice="1 1 []">- a</p>' };
    assert.equal(pasted(own), 'p(- a)');
  });

  it('pastes literally when plain text is asked for, and inside code', () => {
    const plain = afterwards((session) => {
      session.editor.view.input.shiftKey = true;
      session.paste('- **a**');
    });
    assert.equal(plain, 'p(- **a**)');
    const code = doc({ type: 'codeBlock', content: [text('ab')] });
    assert.equal(pasted('- **a**', code, 2), 'codeBlock(a- **a**b)');
    assert.equal(pasted('**x**', doc(p(text('ab', 'code'))), 2), 'p(<code>a**x**b</>)');
  });

  it('links selected text to a pasted address', () => {
    assert.equal(
      pasted('https://example.com/a', doc(p('abcd')), { from: 1, to: 5 }),
      'p(<link https://example.com/a>abcd</>)',
    );
  });
});

describe('where it lands', () => {
  const list = '- one\n- two';
  const items = 'li(p(one))li(p(two))';

  it('keeps the sentence and the list apart', () => {
    assert.equal(pasted(list, doc(p('abcd')), 5), `p(abcd) | ul(${items})`);
    assert.equal(pasted(list, doc(p('abcd')), 3), `p(ab) | ul(${items}) | p(cd)`);
    assert.equal(pasted(list, doc(p('abcd')), { from: 1, to: 5 }), `ul(${items})`);
    assert.equal(pasted('x\n\n- y\n\nz', doc(p('abcd')), 3), 'p(abx) | ul(li(p(y))) | p(zcd)');
  });

  it('does not read a marker in the middle of a sentence', () => {
    assert.equal(pasted('1986. A year', doc(p('born in ')), 9), 'p(born in 1986. A year)');
    assert.equal(pasted(' **x** ', doc(p('abcd')), 3), 'p(ab <bold>x</> cd)');
  });

  it('adds items to the list it is pasted into', () => {
    assert.equal(pasted(list, doc(ul(li(p('aa')))), 5), `ul(li(p(aa))${items})`);
    assert.equal(pasted(list, doc(ul(li(p('aa')))), 4), `ul(li(p(a))${items}li(p(a)))`);
    assert.equal(pasted(list, doc(ul(li(p('aa')), li(p()))), 9), `ul(li(p(aa))${items})`);
    assert.equal(
      pasted(list, doc(ul(li(p('aa'), ul(li(p('n')))))), 5),
      `ul(li(p(aa)ul(li(p(n))))${items})`,
    );
  });

  it('splits a heading inside a list item into items that can be saved', () => {
    const heading = { type: 'heading', attrs: { level: 2 }, content: [text('abcd')] };
    const nested = doc(ul(li(p('a'), heading)));
    assert.equal(pasted(list, nested, 6), `ul(li(p(a))${items}li(p()h2(abcd)))`);
    assert.equal(pasted(list, nested, 8), `ul(li(p(a)h2(ab))${items}li(p()h2(cd)))`);
    assert.equal(pasted(list, nested, 10), `ul(li(p(a)h2(abcd))${items})`);
  });

  it('keeps the heading it splits', () => {
    const title = doc({ type: 'heading', attrs: { level: 1 }, content: [text('Title')] });
    assert.equal(pasted('- x', title, 1), 'ul(li(p(x))) | h1(Title)');
    assert.equal(pasted('---', title, 1), 'horizontalRule() | h1(Title)');
    assert.equal(pasted(list, title, 3), `h1(Ti) | ul(${items}) | h1(tle)`);
    assert.equal(pasted(list, title, 6), `h1(Title) | ul(${items})`);
  });

  it('nests another kind of block under a list item', () => {
    assert.equal(pasted('1. x', doc(ul(li(p()))), 3), 'ul(li(p()ol(li(p(x)))))');
  });

  const typed = (markdown, document, selection) =>
    afterwards(
      (session) => {
        session.paste(markdown);
        session.input('Z');
      },
      document,
      selection,
    );

  it('keeps a pasted rule when typing continues', () => {
    const title = doc({ type: 'heading', attrs: { level: 1 }, content: [text('Title')] });
    assert.equal(typed('---', doc(p('abcd')), 1), 'horizontalRule() | p(Zabcd)');
    assert.equal(typed('---', title, 1), 'horizontalRule() | h1(ZTitle)');
    assert.equal(typed('one\n\n---', doc(p('abcd')), 3), 'p(abone) | horizontalRule() | p(Zcd)');
    assert.equal(
      typed('\n---', doc(p('abcd'), p('next')), 5),
      'p(abcd) | horizontalRule() | p(Z) | p(next)',
    );
    const quote = '> a\n>\n> ---';
    assert.equal(typed(quote), 'blockquote(p(a)horizontalRule()) | p(Z)');
    assert.equal(typed(quote, doc(p('abcd')), 1), 'blockquote(p(a)horizontalRule()) | p(Zabcd)');
    const item = '- a\n\n  ---';
    assert.equal(typed(item, doc(ul(li(p('x')))), 4), 'ul(li(p(x))li(p(a)horizontalRule()p(Z)))');
    assert.equal(
      typed(item, doc(ul(li(p('xy')))), 4),
      'ul(li(p(x))li(p(a)horizontalRule())li(p(Zy)))',
    );
  });

  it('leaves the cursor after what was inserted', () => {
    assert.equal(typed(list, doc(p('abcd')), 3), 'p(ab) | ul(li(p(one))li(p(twoZ))) | p(cd)');
    assert.equal(typed('**x**', doc(p('abcd')), 3), 'p(ab<bold>x</>Zcd)');
    assert.equal(typed('- y\n\nz', doc(p('abcd')), 3), 'p(ab) | ul(li(p(y))) | p(zZcd)');
    assert.equal(typed('---'), 'horizontalRule() | p(Z)');
    assert.equal(typed(list, doc(ul(li(p('aa')))), 4), 'ul(li(p(a))li(p(one))li(p(twoZ))li(p(a)))');
  });

  it('undoes as one step, without taking earlier typing with it', () => {
    const undone = afterwards((session) => {
      session.input('t');
      session.paste('\n- **one**\n- https://example.com/a');
      session.editor.commands.undo();
    });
    assert.equal(undone, 'p(t)');
  });

  it('converts text dropped from elsewhere', () => {
    const dropped = afterwards(
      (session) => session.drop({ 'text/plain': list }, 5),
      doc(p('abcd'), p('e')),
    );
    assert.equal(dropped, `p(abcd) | ul(${items}) | p(e)`);
  });
});

describe('text a keyboard or dictation tool inserts whole', () => {
  it('becomes formatting before the browser splits it', () => {
    const session = open();
    assert.equal(session.commit('Shopping:\n\n- **a**\n- b').defaultPrevented, true);
    assert.equal(session.saved(), 'p(Shopping:) | ul(li(p(<bold>a</>))li(p(b)))');
    session.close();
  });

  it('is left to the browser when there is nothing to format', () => {
    const session = open();
    assert.equal(session.commit('hello there').defaultPrevented, false);
    session.close();
  });

  it('is never lost, whatever Markdown it ends with', () => {
    const input = (value, document, selection) =>
      afterwards((session) => session.input(value), document, selection);
    assert.equal(input('**a**'), 'p(<bold>a</>)');
    assert.equal(input('say `a`'), 'p(say <code>a</>)');
    assert.equal(input('- alpha'), 'ul(li(p(alpha)))');
    assert.equal(input('pha**', doc(p('**al')), 5), 'p(<bold>alpha</>)');
    assert.equal(input('- '), 'ul(li(p()))');
    assert.equal(input('hello '), 'p(hello )');
  });

  it('converts a finished composition, and never one in progress', async () => {
    const session = open();
    const { view } = session.editor;
    session.event('compositionstart', { data: '' });
    view.dispatch(view.state.tr.insertText('- alpha **b**'));
    session.event('beforeinput', { inputType: 'insertCompositionText', data: '- alpha **b**' });
    assert.equal(session.saved(), 'p(- alpha **b**)');
    session.event('compositionend', { data: '- alpha **b**' });
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(session.saved(), 'ul(li(p(alpha <bold>b</>)))');
    session.editor.commands.undo();
    assert.equal(session.saved(), 'p(- alpha **b**)');
    session.close();
  });
});

describe('typing one character at a time', () => {
  it('still follows the upstream rules', () => {
    const typed = afterwards((session) => {
      for (const character of '- alpha **b**') session.input(character);
    });
    assert.equal(typed, 'ul(li(p(alpha <bold>b</>)))');
  });
});
