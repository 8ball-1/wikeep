import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-expect-error a plain script, kept free of types so it runs without a build
import { LANGUAGES, SAME, sentences, words } from '../words.mjs';

const holes = (s: string) => (s.match(/\{\d\}/g) ?? []).sort().join();
test('every language has every sentence, with its gaps in place', () => {
  const all: string[] = sentences();
  assert.ok(all.length > 600);
  assert.deepEqual(LANGUAGES.sort(), ['de', 'es', 'fr', 'hi', 'ja', 'pt', 'zh']);
  for (const l of LANGUAGES) {
    const have: Record<string, string> = words(l);
    assert.deepEqual(all.filter((s) => !have[s]), [], `${l} is missing words. Run: node words.mjs ${l}`);
    assert.deepEqual(Object.keys(have).filter((s) => !all.includes(s) && !SAME.has(s)), [], `${l} has words the app no longer uses`);
    for (const s of all) assert.equal(holes(have[s]!), holes(s), `${l}: ${s}`);
  }
});
