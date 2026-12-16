import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./test-helpers.js";

// Recorded util-linux 2.39.3 with localedef de_DE / ISO-8859-1.
// UTF-8 isprint still classifies individual bytes, not Unicode characters.
for (const [env, extended, point] of [
  [{ LC_ALL: "de_DE.ISO-8859-1" }, true, ","],
  [{ LANG: "de_DE.ISO-8859-1", LC_CTYPE: "C" }, false, ","],
  [{ LANG: "de_DE.ISO-8859-1", LC_NUMERIC: "C" }, true, "."],
  [{ LANG: "de_DE.ISO-8859-1", LC_ALL: "C" }, false, "."],
  [{ LANG: "de_DE.UTF-8" }, false, ","],
  [{ LC_ALL: "C.UTF-8" }, false, "."],
  [{ LC_ALL: "POSIX" }, false, "."],
  [{ LC_ALL: "", LC_NUMERIC: "", LANG: "de_DE.ISO-8859-1" }, true, ","],
  [{ LC_ALL: "not_a_locale" }, false, "."],
] as const) {
  test(`locale byte classification: ${JSON.stringify(env)}`, async () => {
    const result = await run(['-e', '4/1 "%_p" "|" 4/1 "%_c " "|" 4/1 "%_u "'],
      Buffer.from('417f80e9'.repeat(3), 'hex'), {}, { env });
    assert.deepEqual(result, { exitCode: 0, stderr: '', stdout: Buffer.from(
      extended ? 'A..\xe9|A 177 200 \xe9|A del 80 \xe9' : 'A...|A 177 200 351|A del 80 e9', 'latin1').toString('hex') });
  });

  test(`locale float formatting: ${JSON.stringify(env)}`, async () => {
    const input = new Uint8Array(new Float64Array([1.25, 2, 1.25, 1.25]).buffer);
    const result = await run(['-e', '"%+.2f|%#.0f|%.2e|%.3g\\n"'], input, {}, { env });
    assert.deepEqual(result, { exitCode: 0, stderr: '', stdout: Buffer.from(
      `+1${point}25|2${point}|1${point}25e+00|1${point}25\n`).toString('hex') });
  });
}

test('canonical and escaped character layouts retain locale bytes across full and partial rows', async () => {
  const env = { LC_ALL: 'de_DE.ISO-8859-1' };
  const canonical = await run(['-C'], Buffer.alloc(17, 0xe9), {}, { env });
  assert.deepEqual(canonical, { exitCode: 0, stderr: '', stdout: Buffer.from(
    '00000000  e9 e9 e9 e9 e9 e9 e9 e9  e9 e9 e9 e9 e9 e9 e9 e9  |' + '\xe9'.repeat(16) + '|\n' +
    '00000010  e9                                                |\xe9|\n00000011\n', 'latin1').toString('hex') });
  const escaped = await run(['-c'], Buffer.from([0xe9]), {}, { env });
  assert.deepEqual(escaped, { exitCode: 0, stderr: '', stdout: Buffer.from(
    '0000000   \xe9' + ' '.repeat(60) + '\n0000001\n', 'latin1').toString('hex') });
});

test('locale rendering keeps output byte limits and accounts for the character table', async () => {
  const env = { LC_ALL: 'de_DE.ISO-8859-1' };
  const input = Buffer.from([0xe9]);
  assert.deepEqual(await run(['-e', '"%_p"'], input, { limits: { maxOutputBytes: 1 } }, { env }),
    { exitCode: 0, stdout: 'e9', stderr: '' });
  assert.deepEqual(await run(['-e', '"%_p"'], input, { limits: { maxBufferedBytes: 2048 } }, { env }),
    { exitCode: 1, stdout: '', stderr: Buffer.from('hexdump: buffered bytes limit exceeded\n').toString('hex') });
  assert.deepEqual(await run(['-e', '"%.2f"'], new Uint8Array(new Float64Array([1.25]).buffer),
    { limits: { maxOutputBytes: 3 } }, { env }),
    { exitCode: 1, stdout: '', stderr: Buffer.from('hexdump: output bytes limit exceeded\n').toString('hex') });
});

test('hd uses the same locale classification', async () => {
  const result = await run([], Buffer.from([0xe9]), {}, { env: { LC_CTYPE: 'de_DE.ISO-8859-1' } }, 'hd');
  assert.deepEqual(result, { exitCode: 0, stderr: '', stdout: Buffer.from(
    '00000000  e9                                                |\xe9|\n00000001\n', 'latin1').toString('hex') });
});
