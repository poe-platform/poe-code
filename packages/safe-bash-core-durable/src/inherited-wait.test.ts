import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash stdin/script results. Logical task 1 replaces the parent child PID.
const fixtures = [
  { body: 'wait %1; printf "$?"', output: '-1\n', diagnostic: '' },
  { body: 'wait "$!"; printf "$?"', output: '-1\n', diagnostic: '' },
  { body: 'wait -p result %1; printf "$?" "$result"', output: "-1:3\n", diagnostic: '' },
  { body: 'wait -p result "$!"; printf "$?" "$result"', output: "-1:3\n", diagnostic: '' },
  { body: 'i=0; wait -p "result[i++]" %1; printf "$?" "${result[0]}" "$i"', output: "-1:3:1\n", diagnostic: '' },
  { body: 'wait -n -p result %1; printf "$?" "$result"', output: "0:3\n", diagnostic: '' },
  { body: 'wait -n -p result; printf "$?" "$result"', output: "0:3\n", diagnostic: '' },
  { body: 'wait -p result; printf "$?" "${result-unset}"', output: '0:unset\n', diagnostic: '' },
  { body: 'wait %1; printf "$?"; wait %1; printf "$?"', output: '-1\n-1\n', diagnostic: '' },
  { body: 'wait "$!"; printf "$?"; wait "$!"; printf "$?"', output: '-1\n-1\n', diagnostic: '' },
  { body: 'f() { wait %1; }; f; printf "$?"', output: '-1\n', diagnostic: '' },
  { body: 'for item in a; do wait %1; done; printf "$?"', output: '-1\n', diagnostic: '' },
  { body: 'eval "wait %1"; printf "$?"', output: '-1\n', diagnostic: '' },
  { body: 'inner=$(wait %1); printf "$?"', output: '255\n', diagnostic: '' },
  { body: 'f() { wait %1; return; }; f; printf "$?"', output: '-1\n', diagnostic: '' },
  { body: 'trap \'printf "$?"\' EXIT; wait %1', output: '-1\n', diagnostic: '' },
  { body: '{ exit 7; } & wait -n -p result; printf "$?" "$result"; wait -n -p result; printf "$?" "$result"', output: "7:5\n0:3\n", diagnostic: '' },
  { body: 'wait %1; printf "$?"; jobs >&-; wait %1; printf "$?"', output: '-1\n127\n', diagnostic: 'wait: %1: no such job\n' },
  { body: 'wait %1; jobs -p %1; wait "$!"; printf "$?"', output: "3\n0\n", diagnostic: '' },
  { body: 'wait %1; jobs >&-; wait "$!"; printf "$?"', output: '0\n', diagnostic: '' },
  { body: 'wait %1; jobs %1 >&-; wait -p result "$!"; printf "$?" "$result"', output: "0:3\n", diagnostic: '' },
  { body: 'wait %1; inner=$(wait "$!"; printf "$?"); printf "$inner"', output: '0\n', diagnostic: '' },
  { body: 'wait %1; wait "$!"; printf "$?"', output: '-1\n', diagnostic: '' },
  { body: 'wait "$!"; jobs -p %1; wait "$!"; printf "$?"', output: "3\n-1\n", diagnostic: '' },
];

for (const fixture of fixtures) test('inherited waits preserve local outcomes without consuming the parent receipt: ' + fixture.body, async () => {
  for (const restore of [false, true]) {
    const fs = createMemoryFuseFileSystem(), released = Promise.withResolvers<void>();
    let children = 0;
    const commands = new CommandRegistry([
      { name: 'gate', execute: async () => { children++; await released.promise; return { exitCode: 7 }; } },
      { name: 'release', execute: () => { released.resolve(); return { exitCode: 0 }; } },
      { name: 'printf', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join(':') + '\n')); return { exitCode: 0 }; } },
    ]);
    const source = 'gate & value=$( ' + fixture.body + ' ); printf "$value"; release; wait "$!"';
    let execution = new DurableExecution(source, { fs, commands });
    try {
      for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 7); assert.equal(children, 1);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output);
      assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.diagnostic);
    } finally { released.resolve(); await fs.destroy(); }
  }
});

test('waiting for an inherited completed receipt leaves other inherited jobs running', async () => {
  const fs = createMemoryFuseFileSystem(), released = Promise.withResolvers<void>(), settled = Promise.withResolvers<void>();
  const commands = new CommandRegistry([
    { name: 'finish', execute: () => ({ exitCode: 7 }) },
    { name: 'settle', execute: async () => { await settled.promise; return { exitCode: 0 }; } },
    { name: 'gate', execute: async () => { await released.promise; return { exitCode: 0 }; } },
    { name: 'release', execute: () => { released.resolve(); return { exitCode: 0 }; } },
    { name: 'printf', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join(':') + '\n')); return { exitCode: 0 }; } },
  ]);
  const source = 'gate & finish & settle; value=$(wait %2; printf "$?"; jobs -rp); printf "$value"; release; wait';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(); if (event.kind === 'background-leave' && event.task === '4') settled.resolve();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '7\n3\n');
    assert.equal(execution.result.stderr.length, 0);
  } finally { released.resolve(); settled.resolve(); await fs.destroy(); }
});
