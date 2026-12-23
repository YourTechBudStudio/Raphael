import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { EXCERPT_PREVIEW_CHARS, excerptProjection } from './projection.ts';

describe('excerptProjection', () => {
  it('omits empty or whitespace-only bodies', () => {
    assert.equal(excerptProjection(''), undefined);
    assert.equal(excerptProjection('   \n\t  '), undefined);
  });

  it('normalizes whitespace on short text without adding an ellipsis', () => {
    assert.equal(excerptProjection('  First line\n\nsecond   line  '), 'First line second line');
  });

  it('truncates long prose on a word boundary with an ellipsis', () => {
    const words = Array.from({ length: 40 }, (_, i) => `word${String(i)}`).join(' ');
    const result = excerptProjection(words);
    assert.ok(result !== undefined);
    assert.ok(result.endsWith('…'));
    assert.ok([...result].length <= 141);
    assert.ok(!result.endsWith(' …'));
  });

  it('never splits a multi-unit emoji when truncating without spaces', () => {
    const emojis = '🎉'.repeat(160);
    const result = excerptProjection(emojis);
    assert.ok(result !== undefined);
    assert.equal(result, `${'🎉'.repeat(140)}…`);
    // No lone UTF-16 surrogates remain.
    assert.equal(/[\uD800-\uDFFF]/.test(result.replaceAll('🎉', '')), false);
  });

  it('adds an ellipsis when source text continued past the prefix even after whitespace collapse', () => {
    const padded = `${'hello '.repeat(10)}${' '.repeat(EXCERPT_PREVIEW_CHARS)}tail`;
    const prefix = [...padded].slice(0, EXCERPT_PREVIEW_CHARS + 1).join('');
    const result = excerptProjection(prefix);
    assert.equal(result, `${'hello '.repeat(10).trim()}…`);
  });
});
