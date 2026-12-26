import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { ogLanguageWarning, ogLanguageWarnings } from './language-coverage.js';

describe('ogLanguageWarning', () => {
  it('accepts languages the font subset covers', () => {
    for (const language of ['en', 'en-US', 'bg', 'el', 'uk', 'sr', 'sr-Latn', 'pl', 'tr']) {
      assert.equal(ogLanguageWarning('SITE_LANGUAGE', language), null, language);
    }
  });

  it('warns about scripts outside the subset', () => {
    for (const language of ['ja', 'zh', 'ar', 'he', 'hi', 'ka']) {
      assert.match(ogLanguageWarning('SITE_LANGUAGE', language) ?? '', /missing glyphs/, language);
    }
  });

  it('warns about Vietnamese, whose Latin letters are outside the subset', () => {
    assert.match(ogLanguageWarning('SITE_LANGUAGE', 'vi') ?? '', /missing glyphs/);
  });

  it('warns about values that are not language codes', () => {
    for (const language of ['English', 'Brazilian Portuguese', 'en_US', '']) {
      assert.match(ogLanguageWarning('SITE_LANGUAGE', language) ?? '', /not a known language code/, language);
    }
  });

  it('stays in step with the ranges the font is built from', () => {
    const script = readFileSync(new URL('../../scripts/build-og-font.mjs', import.meta.url), 'utf8');
    for (const range of ['U+0020-00FF', 'U+0100-017F', 'U+0370-03FF', 'U+0400-04FF']) {
      assert.ok(script.includes(`'${range}'`), `${range} is still in the subset`);
    }
    assert.ok(!/U\+1E/i.test(script), 'if Latin Extended Additional is added, drop UNCOVERED_LATIN');
  });
});

describe('ogLanguageWarnings', () => {
  it('names the knob for each affected channel', () => {
    assert.deepEqual(ogLanguageWarnings({ site: 'bg', linkedin: 'en' }), []);
    const [warning, ...rest] = ogLanguageWarnings({ site: 'en', linkedin: 'ja' });
    assert.match(warning ?? '', /^LINKEDIN_LANGUAGE="ja"/);
    assert.deepEqual(rest, []);
  });

  it('reports equivalent language tags once and preserves the configured spelling', () => {
    const [warning, ...rest] = ogLanguageWarnings({ site: 'ja-JP', linkedin: 'JA-jp' });
    assert.match(warning ?? '', /^SITE_LANGUAGE="ja-JP"/);
    assert.deepEqual(rest, []);
    assert.equal(ogLanguageWarnings({ site: 'ja-JP', linkedin: 'ja-CN' }).length, 2);
  });

  it('reports a shared language once', () => {
    assert.equal(ogLanguageWarnings({ site: 'ja', linkedin: 'ja' }).length, 1);
  });
});
