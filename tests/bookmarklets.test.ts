// The bookmarklets are plain files wrapped at runtime; make sure each wrapped body parses.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

for (const name of ['instagram', 'youtube', 'whatsapp']) {
  test(`${name} bookmarklet compiles`, () => {
    const code = readFileSync(new URL(`../public/bookmarklets/${name}.js`, import.meta.url), 'utf8');
    const body = `void((()=>{const APP=${JSON.stringify('https://example.vercel.app')};\n${code}\n})())`;
    assert.doesNotThrow(() => new Function(body));
    const href = 'javascript:' + encodeURIComponent(body);
    assert.ok(href.length < 64_000, `bookmarklet is ${href.length} characters`);
  });
}
