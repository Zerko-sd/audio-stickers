// The bookmarklets are plain files wrapped at runtime; make sure each wrapped body parses.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {bookmarkletBody} from '../lib/bookmarklet.ts';

const read = (name: string) => readFile(new URL(`../public/bookmarklets/${name}.js`, import.meta.url), 'utf8');

for (const name of ['grab', 'whatsapp'] as const) {
  test(`${name} bookmarklet compiles`, async () => {
    const body = await bookmarkletBody(name, 'https://example.vercel.app', read);
    assert.doesNotThrow(() => new Function(body));
    const href = 'javascript:' + encodeURIComponent(body);
    assert.ok(href.length < 64_000, `bookmarklet is ${href.length} characters`);
  });
}

test('grab bookmarklet runs the YouTube half only on youtube.com', async () => {
  const body = await bookmarkletBody('grab', 'https://example.vercel.app', read);
  const pick = /if\((\/.*?\/)\.test\(location\.hostname\)\)/.exec(body);
  assert.ok(pick, 'hostname check not found');
  const pattern = new Function(`return ${pick[1]}`)() as RegExp;
  assert.ok(pattern.test('www.youtube.com'));
  assert.ok(pattern.test('m.youtube.com'));
  assert.ok(!pattern.test('www.instagram.com'));
});
