import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { toByteSource } from 'safe-bash-contracts';
import { registerYieldCheckpoint } from 'safe-bash-contracts/yield';
import { formatCustom, parseCustom } from './custom.js';
import { Budget, settings } from './internal.js';
import { run } from './test-helpers.js';

// A final-address unit ends the current format for each data block.
for (const [label, formats, input, expected] of [
  ['one-byte trigger', ['"end=%_Ax\\n" 1/1 "%02x"'], 'A', 'end=1\n'],
  ['beginning over two blocks', ['"end=%_Ax\\n" 1/1 "%02x"'], 'AB', 'end=2\n'],
  ['middle over two blocks', ['1/1 "%02x " "end=%_Ax\\n" 1/1 "%02x"'], 'ABCD', '41 43 end=4\n'],
  ['end over two blocks', ['1/1 "%02x " "end=%_Ax\\n"'], 'AB', '41 42 end=2\n'],
  ['independent formats still run', ['"end=%_Ax\\n" 1/1 "%02x"', '1/1 "<%02x>"'], 'AB', '<41><42>end=2\n'],
  ['last final unit in a format wins', ['"first=%_Ax\\n" 1/1 "%02x" "last=%_Ax\\n"'], 'AB', 'last=2\n'],
  ['last final format wins', ['"first=%_Ax\\n" 1/1 "%02x"', '1/1 "<%02x>" "last=%_Ax\\n"'], 'AB', '<41><42>last=2\n'],
] as const) {
  test(`final address: ${label}`, async () => {
    const result = await run(['-v', ...formats.flatMap(format => ['-e', format])], Buffer.from(input));
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, '');
    assert.equal(Buffer.from(result.stdout, 'hex').toString(), expected);
  });
}

for (const [maxOutputBytes, exitCode, stdout] of [
  [12, 0, '41 43 end=4\n'],
  [11, 1, '41 43 '],
  [5, 1, '41 '],
] as const) {
  test(`skipped wide conversion preserves the ${maxOutputBytes}-byte output allowance`, async () => {
    const result = await run(['-v', '-e', '1/1 "%02x " "end=%_Ax\\n" 1/1 "%1000000000x"'], Buffer.from('ABCD'), {
      limits: { maxOutputBytes },
    });
    assert.equal(result.exitCode, exitCode);
    assert.equal(Buffer.from(result.stdout, 'hex').toString(), stdout);
    assert.equal(Buffer.from(result.stderr, 'hex').toString(), exitCode ? 'hexdump: output bytes limit exceeded\n' : '');
  });
}

test('cancellation between active units precedes the final-address boundary', async () => {
  const caller = new AbortController();
  const budget = new Budget({
    command: 'hexdump', args: [], cwd: '/', env: {}, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(''), stdout: { async write() {} }, stderr: { async write() {} }, signal: caller.signal,
  }, settings({ limits: { maxOutputBytes: 4096 } }), caller.signal, caller.signal, { closed: false });
  const format = parseCustom('1/1 "%4096x" 1/1 "%100000x" "end=%_Ax\\n"', budget);
  let checkpoints = 0;
  registerYieldCheckpoint(caller.signal, () => { checkpoints++; caller.abort(false); });
  await assert.rejects(formatCustom(format, Uint8Array.of(65, 66), 2, 0, false, budget), error => error === false);
  assert.equal(checkpoints, 1);
});
