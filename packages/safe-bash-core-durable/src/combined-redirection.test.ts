import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, renameFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('combined redirects truncate or append once and retain binary write order at every boundary', async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'produce', execute: async context => {
    effects++; await context.stdout.write(Uint8Array.of(0, 255)); await context.stderr.write(Uint8Array.of(13)); return { exitCode: 7 };
  } }]);
  const fixtures: [string, number[], number[]][] = [
    ['produce &>/out', [0, 255, 13], []],
    ['produce &>>/out', [65, 0, 255, 13], []],
    ['produce >|/out', [0, 255], [13]],
    ['produce &\\\n>\\\n>/out', [65, 0, 255, 13], []],
    ['produce >\\\n|/out', [0, 255], [13]],
  ];
  try {
    for (const [source, expected, stderr] of fixtures) {
      effects = 0;
      await writeFuseFile(fs, '/out', Uint8Array.of(65));
      let execution = new DurableExecution(source, { commands, fs });
      let opens = 0, merges = 0;
      for (let count = 0; count < 70; count++) {
        const event = await execution.step();
        if (event.kind === 'before-redirection') {
          assert.equal(effects, 0);
          if (event.fd === 1) { opens++; assert.deepEqual([...await readFuseFile(fs, '/out')], [65]); }
          else { merges++; assert.equal(event.fd, 2); assert.equal(event.target, '1'); }
        }
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 7);
      assert.equal(opens, 1); assert.equal(merges, source.includes('&') ? 1 : 0); assert.equal(effects, 1);
      assert.deepEqual([...await readFuseFile(fs, '/out')], expected, source);
      assert.deepEqual([...execution.result.stderr], stderr); assert.equal(execution.result.stdout.length, 0);
      assert.equal(execution.files.size, 0);
    }
  } finally { await fs.destroy(); }
});

test('combined redirects preserve descriptor ordering and numeric arguments', async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: 'produce', execute: async context => {
    calls.push([...context.args]); await context.stdout.write(new TextEncoder().encode('out')); await context.stderr.write(new TextEncoder().encode('err')); return { exitCode: 0 };
  } }]);
  const fixtures: [string, string, string, string[]][] = [
    ['produce &>/out 2>/other', 'out', 'err', []],
    ['produce &>/out >/other', 'err', 'out', []],
    ['produce >/other &>/out', 'outerr', '', []],
    ['produce 2&>/out', 'outerr', 'old', ['2']],
    ['produce "&>" ">|" &>/out', 'outerr', 'old', ['&>', '>|']],
    ['&>/out produce', 'outerr', 'old', []],
  ];
  try {
    for (const [source, expected, other, args] of fixtures) {
      calls.length = 0; await writeFuseFile(fs, '/other', new TextEncoder().encode('old'));
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 90; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished'); assert.deepEqual(calls, [args]);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), expected, source);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/other')), other, source);
      assert.equal(execution.result.stdout.length + execution.result.stderr.length, 0); assert.equal(execution.files.size, 0);
    }
  } finally { await fs.destroy(); }
});

test('pausing between the combined open and duplication retains its inode after rename', async () => {
  const fs = createMemoryFuseFileSystem();
  let targets = 0, effects = 0;
  const commands = new CommandRegistry([
    { name: 'target', execute: async context => { targets++; await context.stdout.write(new TextEncoder().encode('/out')); return { exitCode: 0 }; } },
    { name: 'produce', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('out')); await context.stderr.write(new TextEncoder().encode('err')); return { exitCode: 0 }; } },
  ]);
  const source = '{ produce; produce; } &>$(target)';
  const controller = new AbortController(), reached = Promise.withResolvers<void>();
  try {
    const execution = new DurableExecution(source, { commands, fs, signal: controller.signal });
    const running = execution.run({ onBoundary: event => {
      if (event.kind === 'before-redirection' && event.fd === 2) { reached.resolve(); return 'pause'; }
    } });
    const stopped = assert.rejects(running, reason => reason === controller.signal.reason);
    await reached.promise; await execution.pause();
    assert.equal(targets, 1); assert.equal(effects, 0); assert.equal(execution.files.size, 1);
    await renameFusePath(fs, '/out', '/moved'); await writeFuseFile(fs, '/out', new TextEncoder().encode('replacement'));
    let restored = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    controller.abort(); await stopped;
    for (let count = 0; count < 100; count++) {
      const event = await restored.step();
      restored = DurableExecution.restore(source, restored.snapshot(), { invocations: restored.invocations, commands, fs, files: restored.files, fileOpenings: restored.fileOpenings, predicateChecks: restored.predicateChecks, directoryChecks: restored.directoryChecks, descriptorResolutions: restored.descriptorResolutions, globStats: restored.globStats, directoryOpenings: restored.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(restored.executionState, 'finished'); assert.equal(targets, 1); assert.equal(effects, 2);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/moved')), 'outerrouterr');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'replacement');
    assert.equal(restored.result.stdout.length + restored.result.stderr.length, 0); assert.equal(restored.files.size, 0);
  } finally { controller.abort(); await fs.destroy(); }
});

test('function combined targets expand on calls and sourced redirects retain EXIT cleanup', async () => {
  const fs = createMemoryFuseFileSystem();
  let targets = 0, effects = 0;
  const commands = new CommandRegistry([
    { name: 'target', execute: async context => { targets++; await context.stdout.write(new TextEncoder().encode('/out')); return { exitCode: 0 }; } },
    { name: 'produce', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('out')); await context.stderr.write(new TextEncoder().encode('err')); return { exitCode: 7 }; } },
  ]);
  const body = 'f(){ produce; } &>>$(target); f; f; trap \'produce\' EXIT; exit 9';
  const source = 'source /program &>/scope';
  await writeFuseFile(fs, '/program', new TextEncoder().encode(body));
  try {
    let execution = new DurableExecution(source, { commands, fs });
    let retained = false, definition = false;
    for (let count = 0; count < 200; count++) {
      const event = await execution.step();
      if (event.kind === 'source-enter') { await writeFuseFile(fs, '/program', new TextEncoder().encode('exit 77')); retained = true; }
      if (event.kind === 'before-command' && event.source === body && event.offset === body.indexOf('; f;') + 2) {
        assert.equal(targets, 0); assert.equal(effects, 0); definition = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 9);
    assert.equal(retained && definition, true); assert.equal(targets, 2); assert.equal(effects, 3);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'outerrouterr');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/scope')), 'outerr');
    assert.equal(execution.result.stdout.length + execution.result.stderr.length, 0); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('combined redirects reject malformed syntax before effects', async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'produce', execute: () => { effects++; return { exitCode: 0 }; } }]);
  try {
    await writeFuseFile(fs, '/out', new TextEncoder().encode('old'));
    for (const suffix of ['&>', '&>>', '&>|/out', '&>&3', '&>>>/out', '>|', '>||/out', '&>;/out']) {
      assert.throws(() => new DurableExecution('produce >/out; produce ' + suffix, { commands, fs }), SyntaxError, suffix);
    }
    assert.equal(effects, 0); assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'old');
  } finally { await fs.destroy(); }
});

test('combined redirects retain command ceilings before truncation and reject older checkpoints', async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'produce', execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = 'produce; produce &>/out';
  try {
    await writeFuseFile(fs, '/out', new TextEncoder().encode('old'));
    let execution = new DurableExecution(source, { commands, fs, limits: { maxCommands: 1 } });
    const old = JSON.parse(execution.snapshot()) as Snapshot; Object.assign(old, { version: 38 });
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(old), { commands, fs }), /Invalid durable shell snapshot/);
    await assert.rejects(async () => {
      for (let count = 0; count < 50; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, limits: { maxCommands: 1000 }, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
    }, /command limit/i);
    assert.equal(effects, 1); assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'old');
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});
