import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fragmentFromMarkdown } from './fragment.ts';

const block = (text: string): string | undefined => {
  const document = fragmentFromMarkdown(text, { inline: false });
  return document === undefined ? undefined : JSON.stringify(document.content);
};

describe('fragmentFromMarkdown', () => {
  it('leaves writing that holds no Markdown to the caller', () => {
    for (const text of [
      '',
      'line one\nline two',
      'alpha - beta',
      '    indented words',
      'C:\\_dir\\*.txt',
      'use &amp; or &copy;',
      'A. Smith',
      'a. alpha\nb. beta',
      '#todo buy milk',
      'see https://github.com/a/b/__init__.py now',
      '[1]: https://example.com/a',
      '![alt](https://example.com/i.png)',
      '[a](javascript:x)',
    ]) {
      assert.equal(block(text), undefined, text);
    }
  });

  it('waits for text after a marker', () => {
    for (const text of ['-', '- ', '1. ', '#', '> ', '```']) {
      assert.equal(block(text), undefined, text);
    }
  });

  it('keeps line breaks the author saw', () => {
    const json = block('- one\n  two');
    assert.ok(json?.includes('hardBreak'), json);
  });

  it('drops nothing that the document import would', () => {
    const json = block('- a\n\n[1]: https://example.com/a [](https://example.com/b)');
    assert.ok(json?.includes('[1]: '), json);
    assert.ok(json?.includes('[](https://example.com/b)'), json);
  });

  it('does not read a web address as emphasis or rewrite a refused link', () => {
    const json = block('- https://example.com/__init__.py\n- [a](javascript:x)');
    assert.ok(json?.includes('"href":"https://example.com/__init__.py"'), json);
    assert.ok(json?.includes('[a](javascript:x)'), json);
  });

  it('protects only http and https addresses', () => {
    const json = block('ftp://example.com/__a__');
    assert.ok(json?.includes('{"type":"text","marks":[{"type":"bold"}],"text":"a"}'), json);
  });

  it('reads only inline Markdown when the text continues a line', () => {
    const inline = (text: string) => fragmentFromMarkdown(text, { inline: true });
    assert.equal(inline('1986. A great year'), undefined);
    assert.equal(inline('- one'), undefined);
    assert.deepEqual(inline('- **one** ')?.content, [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: '- ' },
          { type: 'text', marks: [{ type: 'bold' }], text: 'one' },
          { type: 'text', text: ' ' },
        ],
      },
    ]);
  });

  it('gives up on input past the parser bounds rather than failing', () => {
    assert.equal(block(`${'>'.repeat(60)} deep`), undefined);
  });
});
