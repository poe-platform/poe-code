import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseTesseract, recognize } from '../dist/index.js';

const image = await readFile(new URL('./fixtures/digits.png', import.meta.url));

test('Tesseract retains engine, variables, dictionary paths and named configs', () => {
  const request = parseTesseract(['scan.png', 'stdout', '--oem', '3', '-c', 'tessedit_char_whitelist=0123456789', '--user-words', 'words', '--user-patterns', 'patterns', 'settings']);
  assert.equal(request.oem, 3);
  assert.deepEqual(request.config, ['tessedit_char_whitelist 0123456789']);
  assert.equal(request.userWords, 'words');
  assert.equal(request.userPatterns, 'patterns');
  assert.deepEqual(request.configFiles, ['settings']);
});

test('recognition applies safe settings and retains ordinary output', async () => {
  const result = await recognize(image, { oem: 3, psm: 6, config: ['tessedit_char_blacklist 1'], userWords: '2345\n', userPatterns: String.raw`\d\d\d\d` });
  assert.equal(result.text.trim(), '2345');
  assert.equal((await recognize(image, { psm: 6 })).text.trim(), '12345');
});

test('invalid customization fails without relaxing native file boundaries', async () => {
  for (const args of [['-c', 'missing'], ['-c', '=1'], ['--oem', '4'], ['--user-words']]) {
    assert.throws(() => parseTesseract(['scan.png', 'stdout', ...args]));
  }
  for (const config of ['debug_file /denied', 'user_words_file /etc/passwd', 'user_patterns_file /etc/passwd', 'tessedit_write_params_to_file /denied']) {
    await assert.rejects(recognize(image, { config: [config] }), /configuration/);
  }
  for (const options of [{ userWords: 'x'.repeat(65537) }, { userPatterns: 'x\0' }, { config: ['#'.repeat(65536)], userWords: 'word' }]) {
    await assert.rejects(recognize(image, options), /configuration|dictionary/);
  }
  for (const oem of [0, 2]) await assert.rejects(recognize(image, { oem }), /initialize/);
});
