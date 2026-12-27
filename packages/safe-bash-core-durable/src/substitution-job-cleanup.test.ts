import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

const fixtures = [
  { command: 'external', shell: 'substitution', status: '127', diagnostic: 'wait: %1: no such job\n' },
  { command: 'f() { external; }; f', shell: 'substitution', status: '127', diagnostic: 'wait: %1: no such job\n' },
  { command: 'eval external', shell: 'substitution', status: '127', diagnostic: 'wait: %1: no such job\n' },
  { command: '( : )', shell: 'substitution', status: '127', diagnostic: 'wait: %1: no such job\n' },
  { command: ': | :', shell: 'substitution', status: '127', diagnostic: 'wait: %1: no such job\n' },
  { command: 'inner=$( : )', shell: 'substitution', status: '127', diagnostic: 'wait: %1: no such job\n' },
  { command: 'wait %1', shell: 'substitution', status: '127', diagnostic: 'wait: %1: no such job\n' },
  { command: 'wait "$first"', shell: 'substitution', status: '127', diagnostic: 'wait: %1: no such job\n' },
  { command: ':', shell: 'substitution', status: '7', diagnostic: '' },
  { command: 'true', shell: 'substitution', status: '7', diagnostic: '' },
  { command: 'external', shell: 'root', status: '7', diagnostic: '' },
  { command: 'external', shell: 'subshell', status: '0', diagnostic: '' },
  { command: 'external', shell: 'pipeline', status: '0', diagnostic: '' },
  { command: 'external', shell: 'background', status: '0', diagnostic: '' },
];

for (const fixture of fixtures) test('foreground completion cleans substitution jobs in ' + fixture.shell + ': ' + fixture.command, async () => {
  for (const restore of [false, true]) {
    const fs = createMemoryFuseFileSystem(), settled = Promise.withResolvers<void>(), released = Promise.withResolvers<void>();
    let finishes = 0, gates = 0, externals = 0;
    const commands = new CommandRegistry([
      { name: 'finish', execute: () => { finishes++; return { exitCode: 7 }; } },
      { name: 'settle', execute: async () => { await settled.promise; return { exitCode: 0 }; } },
      { name: 'gate', execute: async () => { gates++; await released.promise; return { exitCode: 0 }; } },
      { name: 'release', execute: () => { released.resolve(); return { exitCode: 0 }; } },
      { name: 'external', execute: () => { externals++; return { exitCode: 0 }; } },
      { name: 'true', execute: () => ({ exitCode: 0 }) },
      { name: 'printf', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join(':') + '\n')); return { exitCode: 0 }; } },
      { name: 'copy', execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
    ]);
    const body = 'finish & first=$!; settle; gate & ' + fixture.command + '; wait %1; printf "$?"; wait "$first"; printf "$?"; release; wait';
    const nested = fixture.shell === 'subshell' ? '( ' + body + ' )' : fixture.shell === 'pipeline' ? '{ ' + body + '; } | copy'
      : fixture.shell === 'background' ? '{ ' + body + '; } & wait' : body;
    const source = fixture.shell === 'root' ? body : 'value=$( ' + nested + ' ); printf "$value"';
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
    try {
      for (let count = 0; count < 650 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step(); if (event.kind === 'background-leave') settled.resolve();
        if (event.kind === 'before-wait' && fixture.status === '0') {
          const snapshot = JSON.parse(execution.snapshot()) as Snapshot;
          const state = event.task ? snapshot.tasks[event.task] : snapshot;
          const frame = state?.frames.at(-1);
          if (frame?.kind === 'wait' && frame.phase === 'wait' && frame.args[0] === '%1' && frame.selected[0] === state!.lastBackground) released.resolve();
        }
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(finishes, 1); assert.equal(gates, 1);
      assert.equal(externals, fixture.command.includes('external') ? 1 : 0);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.status + '\n7\n');
      assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.diagnostic);
      assert.equal(execution.result.exitCode, 0);
    } finally { settled.resolve(); released.resolve(); await fs.destroy(); }
  }
});

for (const nested of [false, true]) test('repeated owned waits notify completions in ' + (nested ? 'a descendant subshell' : 'a substitution'), async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'printf', execute: async context => {
    await context.stdout.write(new TextEncoder().encode(context.args.join(':') + '\n')); return { exitCode: 0 };
  } }]);
  const body = '{ exit 7; } & wait %1; first=$?; wait %1; second=$?; wait %1; printf "$first" "$second" "$?"';
  const source = 'value=$( ' + (nested ? '( ' + body + ' )' : body) + ' ); printf "$value"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), nested ? '7:127:127\n' : '7:7:127\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'wait: %1: no such job\n'.repeat(nested ? 2 : 1));
  } finally { await fs.destroy(); }
});
