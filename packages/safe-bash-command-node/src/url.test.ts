import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import platformSource from '#node-platform';
import { createNodeCommand } from './index.js';

test('linked URL appends encode each pair once when the URL is read', () => {
  let encodings = 0;
  const context = {
    require: createRequire(import.meta.url), module: { exports: {} },
    process, Buffer, TextEncoder, TextDecoder, AbortController, AbortSignal,
    encodeURIComponent(value: string) { encodings++; return encodeURIComponent(value); },
  };
  runInNewContext('globalThis.global = globalThis;', context);
  runInNewContext(platformSource, context);
  for (const count of [64, 128, 256, 512]) {
    encodings = 0;
    const href = runInNewContext(`
      var u = new URL('https://example.test/path');
      for (var i = 0; i < ${count}; i++) u.searchParams.append('k' + (16 - i % 17), 'v ' + i + '+é');
      u.href;
    `, context);
    const expected = new URL('https://example.test/path');
    for (let i = 0; i < count; i++) expected.searchParams.append('k' + (16 - i % 17), 'v ' + i + '+é');
    assert.equal(href, expected.href);
    assert.equal(encodings, 2 * count);
    runInNewContext('u.href; u.search; String(u); u.toJSON();', context);
    assert.equal(encodings, 2 * count, 'unchanged URL reads reuse the serialized query');
  }
});

test('linked URL parameters stay live across reads, mutation and URL assignments', async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand().execute({
      command: 'node', args: ['-e', `
        const assert = require('assert/strict');
        const u = new URL('https://example.test/path?raw=~%20#hash'), p = u.searchParams;
        assert.equal(u.search, '?raw=~%20');
        p.append('b', '+é'); p.append('a', 'first'); p.append('a', 'second');
        const query = '?raw=%7E+&b=%2B%C3%A9&a=first&a=second';
        assert.equal(u.search, query);
        assert.equal(u.href, 'https://example.test/path' + query + '#hash');
        assert.equal(String(u), u.href); assert.equal(u.toJSON(), u.href);
        assert.equal(JSON.stringify(u), JSON.stringify(u.href));
        p.sort(); p.delete('a', 'first');
        assert.equal(u.search, '?a=second&b=%2B%C3%A9&raw=%7E+');
        const it = p.entries(); assert.deepEqual(it.next().value, ['a', 'second']);
        p.append('c', 'live'); assert.deepEqual([...it], [['b', '+é'], ['raw', '~ '], ['c', 'live']]);
        p.append('discard', 'old'); u.search = '?fresh=~%20&fresh=two';
        assert.equal(p, u.searchParams); assert.deepEqual([...p], [['fresh', '~ '], ['fresh', 'two']]);
        assert.equal(u.search, '?fresh=~%20&fresh=two');
        p.set('fresh', 'new'); u.pathname = '/next'; u.hash = '#next';
        assert.equal(u.href, 'https://example.test/next?fresh=new#next');
        p.append('discard', 'old'); u.href = 'https://other.test/?reset=1';
        assert.equal(p, u.searchParams); assert.deepEqual([...p], [['reset', '1']]);
        p.append('discard', 'old'); u.search = '';
        assert.equal(p.size, 0); assert.equal(u.href, 'https://other.test/');
        u.search = '?'; p.delete('absent'); assert.equal(u.href, 'https://other.test/');
        p.append('coerced', { toString() { assert.equal(u.search, ''); p.append('inner', '1'); return '2'; } });
        assert.equal(u.search, '?inner=1&coerced=2');
        p.append('pending', '3');
        u.search = { toString() { assert.equal(u.search, '?inner=1&coerced=2&pending=3'); p.append('lost', '4'); return '?assigned=~%20'; } };
        assert.equal(u.search, '?assigned=~%20'); assert.deepEqual([...p], [['assigned', '~ ']]);
        p.append('base', '5'); assert.equal(new URL('#relative', u).search, '?assigned=%7E+&base=5');
        console.log('URL synchronization passed');
      `], fs, cwd: '/', env: {}, signal: AbortSignal.timeout(15000), stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [0, 'URL synchronization passed\n', '']);
  } finally { await fs.destroy(); }
});
