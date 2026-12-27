import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

// Recorded Bash behavior: a parse failure discards the current input unit only.
for (const [source, stdout, status] of [
  ["printf first\n)\nprintf last", 'first', 2],
  ["eval $'printf first\\n)'; printf 'outer:%s' $?", 'firstouter:2', 0],
  ["printf '<%s>' `printf first; )`; printf outer", '<>outer', 0],
  ["printf '<%s>' `printf first\n)`; printf outer", '<first>outer', 0],
  ["value=`printf first\n)`; printf '%s:%s' $? \"$value\"", '2:first', 0],
  ["trap $'printf first\\n)' EXIT; printf outer", 'outerfirst', 0],
  ["trap 'printf exit:%s $?' EXIT\nprintf first\n)", 'firstexit:2', 2],
] as const) test('later syntax failures retain completed input units across restore: ' + source, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), stdout);
    assert.equal(execution.result.exitCode, status);
    assert.match(new TextDecoder().decode(execution.result.stderr), /offset/);
  } finally { await fs.destroy(); }
});

test('a signal at the parsing boundary changes the next unit locale without replaying earlier commands', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'effect', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = "trap 'LC_ALL=C' USR1; effect\nprintf '%s' $'\\u0080'";
  const controller = new AbortController(), reached = Promise.withResolvers<void>();
  const original = new DurableExecution(source, { fs, commands, env: { LC_ALL: 'C.UTF-8' }, signal: controller.signal });
  const running = original.run({ onBoundary: event => { if (event.kind === 'before-source-unit') { reached.resolve(); return 'pause'; } } });
  const stopped = assert.rejects(running, reason => reason === controller.signal.reason);
  try {
    await reached.promise; await original.pause();
    assert.equal(calls, 1);
    const checkpoint = original.snapshot(); controller.abort(); await stopped;
    let execution = DurableExecution.restore(source, checkpoint, { fs, commands });
    execution.deliverSignal('USR1');
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '\\u0080');
  } finally { controller.abort(); await stopped; await fs.destroy(); }
});

test('source input units retain file contents and locals through syntax failure and return', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const body = "LC_ALL=C\nprintf '%s' $'\\u0080'\n)\nprintf wrong";
  await writeFuseFile(fs, '/body', new TextEncoder().encode(body));
  const source = 'f(){ local LC_ALL=C.UTF-8; source /body; printf ":%s:%s" $? "$LC_ALL"; }; f; printf ":%s" "$LC_ALL"';
  try {
    let execution = new DurableExecution(source, { fs, commands, env: { LC_ALL: 'C.UTF-8' } });
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'source-enter') await writeFuseFile(fs, '/body', new TextEncoder().encode('exit 88'));
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '\\u0080:2:C:C.UTF-8');
  } finally { await fs.destroy(); }
});

for (const bytes of [false, true]) test('deferred backtick units retain original ' + (bytes ? 'byte' : 'UTF-16') + ' offsets', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const text = "# 🙂\nprintf '%s' `LC_ALL=C\nprintf '%s' $'\\u0080'`";
  const source = bytes ? Uint8Array.from([35, 32, 255, 10, ...new TextEncoder().encode(text.slice(text.indexOf('\n') + 1))]) : text;
  const expected = typeof source !== 'string' ? Buffer.from(source).indexOf("printf '%s' $'") : text.indexOf("printf '%s' $'");
  let inner = 0, boundary = 0;
  try {
    let execution = new DurableExecution(source, { fs, commands, env: { LC_ALL: 'C.UTF-8' } });
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-command' && event.offset === expected) { inner++; assert.deepEqual(event.source, bytes ? [...source] : source); }
      if (event.kind === 'before-source-unit') { boundary++; assert.equal(event.offset, expected); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(inner, 1); assert.equal(boundary, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '\\u0080');
  } finally { await fs.destroy(); }
});

test('source-unit restore rejects forged cursors, owners and deferred backtick sources before effects', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = ':\neffect `:\neffect`';
  try {
    const execution = new DurableExecution(source, { fs, commands });
    while (true) {
      const event = await execution.step();
      if (event.kind === 'before-command' && event.offset === source.lastIndexOf('effect')) break;
    }
    const snapshot = execution.snapshot();
    for (const corrupt of [
      (state: Snapshot) => { state.sources.at(-1)!.offset++; },
      (state: Snapshot) => { state.sources.at(-1)!.backtick = 0; },
      (state: Snapshot) => { state.sources.at(-1)!.source = 'effect'; },
      (state: Snapshot) => { state.sources.at(-1)!.origin = -1; },
      (state: Snapshot) => { state.sources.at(-1)!.origin = state.sources.at(-1)!.script; },
      (state: Snapshot) => { state.sources.at(-1)!.origin = state.sources.at(-2)!.script; },
      (state: Snapshot) => { state.sources.at(-1)!.byteLocale = 'C' as unknown as boolean; },
      (state: Snapshot) => { const frame = state.frames.findLast(frame => frame.kind === 'script')!; if (frame.kind === 'script') frame.origin = 0; },
      (state: Snapshot) => { const frame = state.frames.findLast(frame => frame.kind === 'script')!; if (frame.kind === 'script') frame.reading = true; },
    ]) {
      const state = JSON.parse(snapshot) as Snapshot; corrupt(state);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
    }
    assert.equal(calls, 0);
    await DurableExecution.restore(source, snapshot, { fs, commands }).run(); assert.equal(calls, 2);
  } finally { await fs.destroy(); }
});

test('restore validates only parsed units and retains locale when tightening syntax limits', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = "LC_ALL=C\nprintf '%s' $'\\u0080'\n)";
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxSyntaxDepth: 2 }, env: { LC_ALL: 'C.UTF-8' } });
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, limits: { maxSyntaxDepth: 1 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 2);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '\\u0080');
  } finally { await fs.destroy(); }
});

test('command limits accumulate through source units and cannot rise on restore', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = 'effect\neffect\neffect';
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxCommands: 2 } });
    await assert.rejects(async () => {
      for (let count = 0; count < 100; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, limits: { maxCommands: 99 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
    }, /Command limit exceeded/);
    assert.equal(calls, 2);
  } finally { await fs.destroy(); }
});

test('many input units retain their source once in a bounded checkpoint', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = Array.from({ length: 80 }, (_, index) => `: ${index} ${'x'.repeat(80)}`).join('\n');
  try {
    const execution = new DurableExecution(source, { fs, commands }); await execution.run();
    const snapshot = execution.snapshot();
    assert.ok(snapshot.length < 25000, `checkpoint grew to ${snapshot.length} bytes for ${source.length} source characters`);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands });
    assert.equal(restored.result.exitCode, 0); assert.equal(restored.executionState, 'finished');
  } finally { await fs.destroy(); }
});
