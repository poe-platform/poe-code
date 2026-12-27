import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('command substitutions in command prefixes inherit completed temporary export bindings', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: { args: string[]; x: string | undefined; captured: string | undefined }[] = [];
  const commands = new CommandRegistry([{ name: 'inspect', execute: async context => {
    rows.push({ args: [...context.args], x: context.env.x, captured: context.env.captured });
    if (context.args[0] === 'capture') await context.stdout.write(new TextEncoder().encode(context.env.x ?? 'absent'));
    return { exitCode: 0 };
  } }]);
  const fixtures = [
    'x=outer; x=temporary captured=$(inspect capture) inspect command; inspect after',
    'x=outer; x=temporary captured=$( (inspect capture) ) inspect command; inspect after',
    'x=outer; f() { inspect command; }; x=temporary captured=$(inspect capture) f; inspect after',
    'x=outer; x=temporary captured=$(inspect capture) eval "inspect command"; inspect after',
  ];
  try {
    for (const source of fixtures) {
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.deepEqual(rows.splice(0), [
        { args: ['capture'], x: 'temporary', captured: undefined },
        { args: ['command'], x: 'temporary', captured: 'temporary' },
        { args: ['after'], x: undefined, captured: undefined },
      ], source);
    }
  } finally { await fs.destroy(); }
});

test('assignment-only substitutions preserve existing export flags without exporting private assignments', async () => {
  const fs = createMemoryFuseFileSystem(), rows: (string | undefined)[] = [];
  const commands = new CommandRegistry([{ name: 'inspect', execute: context => { rows.push(context.env.x); return { exitCode: 0 }; } }]);
  try {
    for (const exported of [false, true]) {
      const source = (exported ? 'export x=outer; ' : 'x=outer; ') + 'x=temporary captured=$(inspect); inspect';
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.deepEqual(rows.splice(0), exported ? ['temporary', 'temporary'] : [undefined, undefined]);
    }
  } finally { await fs.destroy(); }
});
