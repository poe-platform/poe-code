import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('whole-stage redirections close replaced pipes before compound bodies wait for EOF', async () => {
  // Recorded Bash behavior: whole-stage redirects close the pipe; inner temporary redirects retain it.
  for (const stage of ['{ gate; :; }', '( gate; : )', 'if :; then gate; fi', 'for value in once; do gate; done', 'f']) {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), eof = Promise.withResolvers<void>();
    const commands = new CommandRegistry([
      { name: 'gate', execute: async () => { await eof.promise; return { exitCode: 0 }; } },
      { name: 'drain', execute: async context => { for await (const bytes of context.stdin) assert.fail(`Unexpected ${bytes.length} pipe bytes`); eof.resolve(); return { exitCode: 0 }; } },
    ]);
    const source = `f() { gate; :; }; ${stage} >/file | drain`;
    let execution = new DurableExecution(source, { commands, fs, signal: controller.signal });
    try {
      let checked = false;
      for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step();
        if (event.kind === 'before-invocation') {
          const state = JSON.parse(execution.snapshot()) as Snapshot;
          const frame = Object.values(state.tasks).flatMap(task => task.frames).find(frame => frame.kind === 'simple' && frame.invocation?.id === event.invocation);
          if (frame?.kind === 'simple' && frame.args[0] === 'gate') {
            assert.equal(Object.values(state.pipes)[0]!.writers, 0, stage); checked = true;
          }
        }
        execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, signal: controller.signal, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
      }
      assert.equal(checked, true); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    } finally { eof.resolve(); controller.abort(); if (execution.executionState !== 'finished') await execution.step().catch(() => {}); await fs.destroy(); }
  }
});

test('whole-stage redirections remain installed for EXIT handlers across every checkpoint', async () => {
  for (const body of ['{ trap "emit exit" EXIT; emit body; }', 'f', '( trap "emit exit" EXIT; emit body )']) {
    const fs = createMemoryFuseFileSystem();
    const commands = new CommandRegistry([
      { name: 'emit', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args[0] + '\n')); return { exitCode: 0 }; } },
      { name: 'copy', execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
    ]);
    const source = `f() { trap "emit exit" EXIT; emit body; }; ${body} >/file | copy`;
    let execution = new DurableExecution(source, { commands, fs });
    try {
      for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/file')), 'body\nexit\n', body);
      assert.equal(execution.result.stdout.length, 0); assert.equal(execution.files.size, 0);
    } finally { await fs.destroy(); }
  }
});

test('aliases and temporary inner redirections preserve pipe output until the stage finishes', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args[0] + '\n')); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  try {
    for (const [stage, file, output] of [
      ['{ emit body >&3; trap "emit exit >&3" EXIT; emit file; } 3>&1 >/file', 'file\n', 'body\nexit\n'],
      ['{ emit before; emit file >/file; emit after; }', 'file\n', 'before\nafter\n'],
      ['f() { emit file; trap "emit exit" EXIT; } >/file; f', 'file\n', 'exit\n'],
    ]) {
      const source = `${stage} | copy`;
      let execution = new DurableExecution(source, { commands, fs, limits: { maxPipelineBytes: 2 } });
      for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
      }
      assert.equal(execution.executionState, 'finished');
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/file')), file, stage);
      assert.equal(new TextDecoder().decode(execution.result.stdout), output, stage);
    }
  } finally { await fs.destroy(); }
});

test('a directly invoked pipeline function retains its locals and arguments through EXIT', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args[0] + '\n')); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  try {
    for (const redirect of ['', '>/file']) {
      const source = `value=outer; f() { local value=inner; trap 'emit "$value:$1"' EXIT; :; }; f token ${redirect} | copy`;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
      }
      assert.equal(execution.executionState, 'finished');
      const bytes = redirect ? await readFuseFile(fs, '/file') : execution.result.stdout;
      assert.equal(new TextDecoder().decode(bytes), 'inner:token\n');
    }
  } finally { await fs.destroy(); }
});

test('termination can interrupt an early pipe close without leaking redirection ownership', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => {
    for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 };
  } }]);
  const source = 'set -o pipefail; { :; } >/file | copy';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    let signalled = false;
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'before-pipe-close') { execution.deliverSignal('TERM', event.task); signalled = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(signalled, true); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 143); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('nested pipelines in stage EXIT handlers retain the outer redirection through restore', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args[0] + '\n')); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = '{ trap "emit exit | copy" EXIT; emit body; } >/file | copy';
  let execution = new DurableExecution(source, { commands, fs, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(execution.result.stdout.length, 0); assert.equal(execution.files.size, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/file')), 'body\nexit\n');
  } finally { await fs.destroy(); }
});
