import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

// Recorded Bash stdin/script behavior; durable task IDs replace native PIDs.
const line = '[1]+  Exit 7                  finish\n';
const missing = 'jobs: %1: no such job\n';
const fixtures = [
  { tail: 'jobs %1 %1', output: line, diagnostic: missing, status: 1 },
  { tail: 'jobs %1; jobs %1', output: line, diagnostic: missing, status: 1 },
  { tail: 'jobs %1; wait %1', output: line, diagnostic: 'wait: %1: no such job\n', status: 127 },
  { tail: 'jobs %1; wait "$!"', output: line, diagnostic: '', status: 7 },
  { tail: 'wait %1; wait %1', output: '', diagnostic: '', status: 7 },
  { tail: 'wait %1; jobs %1 %1', output: line, diagnostic: missing, status: 1 },
  { tail: 'wait %1; jobs -n %1; jobs %1', output: '', diagnostic: missing, status: 1 },
  { tail: 'jobs -s %1; jobs %1', output: line, diagnostic: missing, status: 1 },
  { tail: 'jobs %1 >&-; jobs %1', output: '', diagnostic: missing, status: 1 },
  { tail: 'jobs -p %1 %1; jobs %1', output: '3\n3\n' + line, diagnostic: '', status: 0 },
  { tail: 'wait %1; jobs -p %1; jobs %1', output: "3\n", diagnostic: missing, status: 1 },
  { tail: 'jobs; jobs %1', output: line.repeat(2), diagnostic: '', status: 0 },
  { tail: 'jobs %1; jobs -x printf %1', output: line + '%1\n', diagnostic: '', status: 0 },
  { tail: 'jobs %1 %1 |& copy', output: line + missing, diagnostic: '', status: 0 },
];

for (const fixture of fixtures) test('completed job retirement: ' + fixture.tail, async () => {
  for (const restore of [false, true]) {
    const fs = createMemoryFuseFileSystem(), settled = Promise.withResolvers<void>();
    let finishes = 0, copies = 0;
    const commands = new CommandRegistry([
      { name: 'finish', execute: () => { finishes++; return { exitCode: 7 }; } },
      { name: 'settle', execute: async () => { await settled.promise; return { exitCode: 0 }; } },
      { name: 'printf', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join(':') + '\n')); return { exitCode: 0 }; } },
      { name: 'copy', execute: async context => { copies++; for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
    ]);
    const source = 'finish & settle; ' + fixture.tail;
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
    try {
      for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step(); if (event.kind === 'background-leave') settled.resolve();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(finishes, 1);
      assert.equal(copies, fixture.tail.includes('copy') ? 1 : 0);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output);
      assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.diagnostic);
      assert.equal(execution.result.exitCode, fixture.status);
    } finally { settled.resolve(); await fs.destroy(); }
  }
});

test('pausing between explicit listing operands retains retirement and the numeric receipt', async () => {
  const fs = createMemoryFuseFileSystem(), reached = Promise.withResolvers<void>();
  let children = 0;
  const commands = new CommandRegistry([{ name: 'finish', execute: () => { children++; return { exitCode: 7 }; } }]);
  const source = 'finish & wait "$!"; jobs %1 %1; wait "$!"';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    const running = execution.run({ onBoundary: event => {
      if (event.kind !== 'before-jobs') return;
      const frame = (JSON.parse(execution.snapshot()) as Snapshot).frames.at(-1);
      if (frame?.kind === 'jobs' && frame.index === 1) { reached.resolve(); return 'pause'; }
    } });
    await reached.promise; await execution.pause();
    const saved = JSON.parse(execution.snapshot()) as Snapshot;
    assert.equal(saved.jobs[0]!.listed, false); assert.equal(saved.jobs[0]!.status, 7);
    assert.equal(saved.currentJob, null); assert.equal(saved.previousJob, null);
    assert.equal(new TextDecoder().decode(execution.result.stdout), line); assert.equal(execution.result.stderr.length, 0);
    execution.resume(); await running;
    assert.equal(children, 1); assert.equal(execution.result.exitCode, 7);
    assert.equal(new TextDecoder().decode(execution.result.stdout), line);
    assert.equal(new TextDecoder().decode(execution.result.stderr), missing);
  } finally { await fs.destroy(); }
});
