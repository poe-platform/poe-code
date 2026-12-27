import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

const cases: { options: string; input: string; first: string[]; tail: string; diagnostic?: string }[] = [
  { options: '-N2 -n1', input: '\na', first: ['0', '\n'], tail: 'a' },
  { options: '-n1 -N2', input: '\na', first: ['0', '\na'], tail: '' },
  { options: '-n " 1"', input: 'abc', first: ['0', 'a'], tail: 'bc' },
  { options: '-n "1 "', input: 'abc', first: ['0', 'a'], tail: 'bc' },
  { options: "-n $'\\t+1\\r\\n'", input: 'abc', first: ['0', 'a'], tail: 'bc' },
  { options: '-n -0', input: 'abc', first: ['0', ''], tail: 'abc' },
  { options: '-n 2147483648', input: 'abc', first: ['1', 'old'], tail: 'abc', diagnostic: 'invalid number' },
  { options: '-n " 1"', input: 'abc', first: ['1', 'old'], tail: 'abc', diagnostic: 'invalid number' },
  { options: '-u9 -u0', input: 'abc', first: ['1', 'old'], tail: 'abc', diagnostic: 'invalid file descriptor' },
  { options: '-u9 -z', input: 'abc', first: ['1', 'old'], tail: 'abc', diagnostic: 'invalid file descriptor' },
  { options: '-u9 -u0 -t0', input: 'abc', first: ['1', 'old'], tail: 'abc', diagnostic: 'invalid file descriptor' },
  { options: '-n0 -u9', input: 'abc', first: ['1', 'old'], tail: 'abc', diagnostic: 'invalid file descriptor' },
  { options: '-u " +0 " -n1', input: 'abc', first: ['0', 'a'], tail: 'bc' },
];
for (const entry of cases) test('read option order and numeric parsing survive every boundary: ' + entry.options, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'x=old; read ' + entry.options + ' x; record "$?" "$x"; read -r tail; record "$tail"';
  let execution = new DurableExecution(source, { fs, commands, stdin: entry.input + '\n' });
  try {
    for (let count = 0; count < 180 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [entry.first, [entry.tail]]);
    const error = new TextDecoder().decode(execution.result.stderr);
    if (entry.diagnostic) assert.ok(error.includes(entry.diagnostic), error); else assert.equal(error, '');
    assert.equal(JSON.parse(execution.snapshot()).inputBytes, entry.input.length + 1);
  } finally { await fs.destroy(); }
});

test('read snapshots reject numeric operands beyond the builtin range', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = 'read -n1 x';
  const execution = new DurableExecution(source, { fs, commands, stdin: 'a' });
  try {
    for (let count = 0; count < 40; count++) if ((await execution.step()).kind === 'before-read') break;
    const snapshot = execution.snapshot();
    for (const key of ['count', 'fd']) {
      const invalid = JSON.parse(snapshot); invalid.frames.at(-1)[key] = 2147483648;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /snapshot/i);
    }
    await execution.run(); assert.equal(JSON.parse(execution.snapshot()).variables.x, 'a');
  } finally { await fs.destroy(); }
});
