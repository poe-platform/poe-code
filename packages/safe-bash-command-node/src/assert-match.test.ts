import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './commands/node/index.js';

test('Node string assertions support the recovered HTML validation calls', async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand().execute({
      command: 'node', args: ['-e', `
        for (const name of ['node:assert', 'node:assert/strict']) {
          const assert = require(name);
          const html = '<meta name="viewport"><button id="reset" type="button">Reset</button>';
          assert.match(html, /name="viewport"/);
          assert.match(html, /id="reset" type="button"/);
          assert.doesNotMatch(html, /<(?:script|link|img)[^>]*(?:src|href)=/i);
          const pattern = /a/g;
          assert.match('aba', pattern);
          assert.equal(pattern.lastIndex, 1);
          assert.match('aba', pattern);
          assert.equal(pattern.lastIndex, 3);
          assert.doesNotMatch('aba', pattern);
          assert.equal(pattern.lastIndex, 0);
          const overridden = /a/;
          overridden.test = overridden.exec = () => { throw Error('overridden method called'); };
          assert.match('abc', overridden);
          assert.doesNotMatch('xyz', overridden);
        }
        console.log('HTML assertions passed');
      `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, 'HTML assertions passed\n');
    assert.equal(stderr, '');
  } finally { await fs.destroy(); }
});

test('Node string assertion failures preserve operators, values and custom errors', async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand().execute({
      command: 'node', args: ['-e', `
        const assert = require('node:assert/strict');
        for (const operator of ['match', 'doesNotMatch']) {
          const regexp = operator === 'match' ? /missing/ : /abc/;
          assert.throws(() => assert[operator]('abc', regexp, 'validation failed'), {
            name: 'AssertionError', code: 'ERR_ASSERTION', operator,
            actual: 'abc', expected: regexp, message: 'validation failed',
          });
          assert.throws(() => assert[operator](42, regexp), {
            name: 'AssertionError', code: 'ERR_ASSERTION', operator, actual: 42, expected: regexp,
          });
          for (const value of [null, 'abc', {}, undefined]) {
            assert.throws(() => assert[operator]('abc', value), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' });
          }
          const error = new Error('caller error');
          assert.throws(() => assert[operator]('abc', regexp, error), e => e === error);
        }
        console.log('assertion errors passed');
      `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, 'assertion errors passed\n');
    assert.equal(stderr, '');
  } finally { await fs.destroy(); }
});
