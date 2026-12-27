import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

const fixtures = [
  { source: 'finish & settle; gate & jobs; release; wait', output: '[1]   Exit 7                  finish\n[2]+  Running                 gate &\n', diagnostic: '' },
  { source: 'gate & finish & settle; jobs; release; wait', output: '[1]-  Running                 gate &\n[2]+  Exit 7                  finish\n', diagnostic: '' },
  { source: 'finish & settle; gate & jobs -p %-; release; wait', output: "4\n", diagnostic: '' },
  { source: 'finish & settle; gate & jobs -p %- | copy; release; wait', output: "4\n", diagnostic: '' },
  { source: 'finish & settle; gate & value=$(jobs -p %-); printf "$value"; release; wait', output: "4\n", diagnostic: '' },
  { source: 'finish & settle; gate & release; wait %-; printf "$?"; wait', output: '0\n', diagnostic: '' },
  { source: 'gate & finish & settle; jobs; external; jobs; release; wait', output: '[1]-  Running                 gate &\n[2]+  Exit 7                  finish\n[1]+  Running                 gate &\n', diagnostic: '' },
  { source: 'gate & gate & value=$(wait; jobs; jobs -p %%); printf "$value"; release; wait', output: '[2]   Done                    gate\n', diagnostic: 'jobs: %%: no such job\n' },
];

for (const fixture of fixtures) test('current and previous jobs follow lifecycle state: ' + fixture.source, async () => {
  for (const restore of [false, true]) {
    const fs = createMemoryFuseFileSystem(), released = Promise.withResolvers<void>(), settled = Promise.withResolvers<void>();
    const commands = new CommandRegistry([
      { name: 'gate', execute: async () => { await released.promise; return { exitCode: 0 }; } },
      { name: 'finish', execute: () => ({ exitCode: 7 }) },
      { name: 'settle', execute: async () => { await settled.promise; return { exitCode: 0 }; } },
      { name: 'release', execute: () => { released.resolve(); return { exitCode: 0 }; } },
      { name: 'external', execute: () => ({ exitCode: 0 }) },
      { name: 'printf', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join(':') + '\n')); return { exitCode: 0 }; } },
      { name: 'copy', execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
    ]);
    let execution = new DurableExecution(fixture.source, { fs, commands, limits: { maxPipelineBytes: 2 } });
    try {
      for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step(); if (event.kind === 'background-leave') settled.resolve();
        if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output);
      assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.diagnostic);
    } finally { released.resolve(); settled.resolve(); await fs.destroy(); }
  }
});
