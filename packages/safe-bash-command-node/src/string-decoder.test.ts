import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

test('StringDecoder preserves UTF-8 replacements and exact output timing for invalid prefixes', async () => {
  const source = await readFile(new URL('./fixtures/string-decoder-invalid-utf8.cjs', import.meta.url), 'utf8');
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand().execute({
      command: 'node', args: ['-e', source], fs, cwd: '/', env: {},
      signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [0, '1512 cases passed\n', '']);
  } finally { await fs.destroy(); }
});

test('StringDecoder decodes the raw byte range of every TypedArray and DataView', async () => {
  const source = await readFile(new URL('./fixtures/string-decoder-views.cjs', import.meta.url), 'utf8');
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand().execute({
      command: 'node', args: ['-e', source], fs, cwd: '/', env: {},
      signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [0, '728 cases passed\n', '']);
  } finally { await fs.destroy(); }
});

test('StringDecoder flushes once and starts each new stream without pending bytes', async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand().execute({
      command: 'node', args: ['--input-type=module', '-e', `
        import { StringDecoder } from 'node:string_decoder';
        import { StringDecoder as plain } from 'string_decoder';
        const assert = require('assert');
        assert.strictEqual(StringDecoder, plain);
        assert.strictEqual(StringDecoder, require('string_decoder').StringDecoder);
        assert.strictEqual(StringDecoder, require('node:string_decoder').StringDecoder);
        // First-stream outputs recorded with Node 22.24.0.
        const cases = [
          ['utf8', '', '', ['', '', '']],
          ['utf8', 'e2', '82', ['', '', '�']],
          ['utf8', 'f09f', '99', ['', '', '�']],
          ['utf8', 'e282', 'ac', ['', '€', '']],
          ['utf8', 'f09f', '9982', ['', '🙂', '']],
          ['utf8', 'e2', '28a1', ['', '�(�', '']],
          ['utf8', 'ed', 'a080', ['', '���', '']],
          ['utf8', 'c0', '80', ['', '��', '']],
          ['utf8', 'ff61', 'fe', ['�a', '�', '']],
          ['utf-8', '61', 'e282', ['a', '', '�']],
          ['utf16le', '61', '', ['', '', '']],
          ['utf16le', '3d', 'd8', ['', '\\ud83d', '']],
          ['utf16le', '3dd8', '42de', ['', '🙂', '']],
          ['utf16le', '6100', '62', ['a', '', '']],
          ['ucs2', '3dd8', '', ['', '', '\\ud83d']],
          ['ucs2', '61', '00', ['', 'a', '']],
          ['base64', 'e2', '82', ['', '', '4oI=']],
          ['base64', 'e2', '', ['', '', '4g==']],
          ['base64', 'e282', 'ac', ['', '4oKs', '']],
          ['base64', '616263', '64', ['YWJj', '', 'ZA==']],
          ['latin1', 'ff', '61', ['ÿ', 'a', '']],
          ['ascii', 'ff', '61', ['\\u007f', 'a', '']],
          ['hex', 'e2', '82', ['e2', '82', '']],
        ];
        for (const [encoding, first, second, expected] of cases) {
          for (const endWithBuffer of [false, true]) {
            const decoder = new StringDecoder(encoding);
            assert.strictEqual(decoder.write(Buffer.from(first, 'hex')), expected[0]);
            assert.strictEqual(decoder.write(Buffer.alloc(0)), '');
            if (endWithBuffer) {
              assert.strictEqual(decoder.end(Buffer.from(second, 'hex')), expected[1] + expected[2]);
            } else {
              assert.strictEqual(decoder.write(Buffer.from(second, 'hex')), expected[1]);
              assert.strictEqual(decoder.write(Buffer.alloc(0)), '');
              assert.strictEqual(decoder.end(), expected[2]);
            }
            assert.strictEqual(decoder.end(), '');
            assert.strictEqual(decoder.end(Buffer.alloc(0)), '');
            const next = Buffer.from(encoding === 'utf16le' || encoding === 'ucs2' ? '2100' : '21', 'hex');
            assert.strictEqual(decoder.write(next) + decoder.end(), next.toString(encoding));
            assert.strictEqual(decoder.end(next), next.toString(encoding));
            assert.strictEqual(decoder.end(), '');
          }
        }
        console.log('ok');
      `], fs, cwd: '/', env: {}, signal: new AbortController().signal,
      stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    assert.equal(stdout, 'ok\n');
  } finally { await fs.destroy(); }
});
