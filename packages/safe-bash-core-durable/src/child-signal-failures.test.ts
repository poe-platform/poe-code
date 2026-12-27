import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution, type FileBinding } from './index.js';

// Recorded Bash counts distinguish an external child's failed launch from a builtin failure.
for (const [body, count, status] of [
  ['missing', 1, 127],
  ['set -m; missing', 1, 127],
  ['command missing', 1, 127],
  ['builtin missing', 0, 1],
  ['effect </missing', 1, 1],
  ['set -m; effect </missing', 1, 1],
  ['effect 1>&9', 1, 1],
  ['effect >"$@"', 1, 1],
  ['effect {fd[0]}>/file', 1, 1],
  ['effect <$(echo /missing)', 1, 1],
  [': </missing', 0, 1],
  ['echo </missing', 0, 1],
  ['f(){ :; }; f </missing', 0, 1],
  ['f(){ :; }; command f </missing', 1, 1],
  ['command effect </missing', 1, 1],
  ['command command effect </missing', 1, 1],
  ['command -v effect </missing', 0, 1],
  ['builtin effect </missing', 0, 1],
  ['exec effect </missing', 0, 1],
  ['(:) </missing', 1, 1],
] as const) test(`failed child notification restores without invoking the command: ${body}`, async () => {
  const fs = createMemoryFuseFileSystem(), files = new Map<string, FileBinding>(), rows: string[][] = [];
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } },
    { name: 'echo', execute: async context => {
      rows.push([...context.args]); await context.stdout.write(new TextEncoder().encode(context.args.join(' ') + '\n')); return { exitCode: 0 };
    } },
  ]);
  const source = `n=0; readonly fd=1; trap '((n+=1))' CHLD; ${body}; status=$?; echo result "$n" "$status"`;
  let execution = new DurableExecution(source, { fs, files, commands });
  try {
    for (let step = 0; step < 500 && execution.executionState !== 'finished'; step++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, files, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows.at(-1), ['result', String(count), String(status)]);
    assert.equal(effects, 0); assert.equal(files.size, 0); assert.ok(execution.result.stderr.length);
  } finally { await fs.destroy(); }
});

for (const body of ['effect >/output', 'set -m; effect >/output', 'effect >/output </missing', 'missing >/output', '{ effect; echo body; } >/output'])
  test(`CHLD handlers use their shell's descriptors after command cleanup: ${body}`, async () => {
    const fs = createMemoryFuseFileSystem(), files = new Map<string, FileBinding>();
    const commands = new CommandRegistry([
      { name: 'effect', execute: () => ({ exitCode: 0 }) },
      { name: 'echo', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join(' ') + '\n')); return { exitCode: 0 }; } },
    ]);
    const source = `trap 'echo child' CHLD; ${body}; echo done`;
    let execution = new DurableExecution(source, { fs, files, commands });
    try {
      for (let step = 0; step < 300 && execution.executionState !== 'finished'; step++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, files, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished');
      assert.equal(new TextDecoder().decode(execution.result.stdout), body.startsWith('{') ? 'done\n' : 'child\ndone\n');
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/output')), body.startsWith('{') ? 'child\nbody\n' : '');
      assert.equal(files.size, 0);
    } finally { await fs.destroy(); }
  });
