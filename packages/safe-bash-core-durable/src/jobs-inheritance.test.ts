import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

const running = '[1]+  Running                 gate &\n';
const fixtures = [
  { source: 'gate & value=$(jobs); printf "$value"; release; wait', output: running },
  { source: 'gate & value=$(jobs -n; jobs -n); jobs -n; printf "$value"; release; wait', output: running.repeat(2) },
  { source: 'gate & value=$(jobs; external; jobs); printf "$value"; release; wait', output: running.repeat(2) },
  { source: 'gate & value=$(jobs -p; jobs -p); printf "$value"; release; wait', output: "3\n3\n" },
  { source: 'gate & value=$(jobs -x printf %1); printf "$value"; release; wait', output: "3\n" },
  { source: 'gate & value=$(gate & jobs; release; wait); printf "$value"; wait', output: '[1]-  Running                 gate &\n[2]+  Running                 gate &\n' },
  { source: 'gate & value=$(f() { jobs; }; f); printf "$value"; release; wait', output: running },
  { source: 'gate & value=$(eval jobs); printf "$value"; release; wait', output: running },
  { source: 'gate & value=$(jobs | copy); printf "$value"; release; wait', output: running },
  { source: 'gate & value=$(printf "$(jobs)"); printf "$value"; release; wait', output: running },
  { source: 'gate & value=$( ( jobs ); jobs); printf "$value"; release; wait', output: running },
  { source: 'gate & value=$(jobs; exit 7); status=$?; jobs -n; printf "$value"; release; wait; exit "$status"', output: running.repeat(2), status: 7 },
  { source: 'gate & ( jobs ); release; wait', output: '' },
  { source: 'gate & { jobs; } | copy; release; wait', output: '' },
  { source: 'gate & f() { jobs; }; f | copy; release; wait', output: '' },
  { source: 'gate & jobs -n | copy; jobs -n; release; wait', output: running.repeat(2) },
];

for (const fixture of fixtures) test('job listing inheritance retains its shell scope: ' + fixture.source, async () => {
  for (const restore of [false, true]) {
    const fs = createMemoryFuseFileSystem(), released = Promise.withResolvers<void>();
    const commands = new CommandRegistry([
      { name: 'gate', execute: async () => { await released.promise; return { exitCode: 0 }; } },
      { name: 'release', execute: () => { released.resolve(); return { exitCode: 0 }; } },
      { name: 'external', execute: () => ({ exitCode: 0 }) },
      { name: 'printf', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join(':') + '\n')); return { exitCode: 0 }; } },
      { name: 'copy', execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
    ]);
    let execution = new DurableExecution(fixture.source, { fs, commands, limits: { maxPipelineBytes: 2 } });
    try {
      for (let count = 0; count < 700 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status ?? 0);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output); assert.equal(execution.result.stderr.length, 0);
    } finally { released.resolve(); await fs.destroy(); }
  }
});
