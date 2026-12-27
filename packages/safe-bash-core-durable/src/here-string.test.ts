import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('here-strings expand once without splitting or globbing and append one newline', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => { for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } }]);
  await writeFuseFile(fs, '/one.txt', new Uint8Array());
  const fixtures: [string, string][] = [
    ['copy <<<""', '\n'],
    ['copy <<<$missing', '\n'],
    ['x="a b *.txt"; copy <<<$x', 'a b *.txt\n'],
    ['x=old; x=new copy <<<$x', 'old\n'],
    ['set -- "a b" "" c; IFS=:; copy <<<$@; copy <<<"$@"; copy <<<$*; copy <<<"$*"', 'a b  c\na b  c\na b::c\na b::c\n'],
    ["copy <<<$'a\\nb\\n'", 'a\nb\n\n'],
    ['copy <\\\n<\\\n<"continued"', 'continued\n'],
    ['f(){ copy; } <<<$1; f "a b"; f last', 'a b\nlast\n'],
  ];
  try {
    for (const [source, expected] of fixtures) {
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 100; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished', source);
      assert.equal(new TextDecoder().decode(execution.result.stdout), expected, source);
      assert.equal(execution.result.stderr.length, 0, source);
      assert.equal((JSON.parse(execution.snapshot()) as Snapshot).inputBytes, new TextEncoder().encode(expected).length);
    }
  } finally { await fs.destroy(); }
});

test('here-string preparation retains captures and the selected input across signal delivery', async () => {
  const fs = createMemoryFuseFileSystem();
  const effects: string[] = [];
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { effects.push(context.args[0]!); await context.stdout.write(new TextEncoder().encode(context.args[0] + '\n\n')); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = 'copy(){ command copy; }; trap "x=changed" USR1; x=original; : || copy <<<$(emit wrong); copy <<<"$x:$(emit one):$(emit two)"';
  let preparations = 0, selected = false;
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind === 'before-here-string') { preparations++; assert.deepEqual(effects, []); }
      if (event.kind === 'before-redirection') {
        selected = true; assert.equal(event.target, 'original:one:two\n'); execution.deliverSignal('USR1');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(preparations, 1); assert.equal(selected, true); assert.deepEqual(effects, ['one', 'two']);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'original:one:two\n');
    assert.equal((JSON.parse(execution.snapshot()) as Snapshot).variables.x, 'changed');
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('here-string descriptor aliases and child scopes share one saved input cursor', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'record', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join('|') + '\n')); return { exitCode: 0 }; } }]);
  const source = "{ read -u 3 -N 2 first; (read -u 4 -N 2 second; record \"$second\"); read -u 3 last; record \"$first\" \"$last\"; } 3<<<abcdef 4<&3 >/out";
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 130; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'cd\nab|ef\n');
    assert.equal((JSON.parse(execution.snapshot()) as Snapshot).inputBytes, 7);
    assert.equal(execution.files.size, 0); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('here-strings and here-documents share their retained byte ceiling including the added newline', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  try {
    for (const source of [': <<<abc', ': 3<<END <<<x\na\nEND']) {
      const execution = new DurableExecution(source, { commands, fs, limits: { maxHereDocumentBytes: 3 } });
      await assert.rejects(execution.run(), /here-document byte limit/i);
      assert.equal(execution.files.size, 0);
    }
    const source = ': <<<abc';
    const execution = new DurableExecution(source, { commands, fs, limits: { maxHereDocumentBytes: 4 } });
    for (let count = 0; count < 10; count++) if ((await execution.step()).kind === 'before-redirection') break;
    const checkpoint = execution.snapshot();
    const limited = DurableExecution.restore(source, checkpoint, { commands, fs, limits: { maxHereDocumentBytes: 3 } });
    await assert.rejects(limited.run(), /here-document byte limit/i);
    const resumed = DurableExecution.restore(source, checkpoint, { commands, fs, limits: { maxHereDocumentBytes: 100 } });
    await resumed.run();
    assert.equal((JSON.parse(resumed.snapshot()) as Snapshot).limits.maxHereDocumentBytes, 4);
    assert.equal((JSON.parse(resumed.snapshot()) as Snapshot).inputBytes, 0);
  } finally { await fs.destroy(); }
});

test('live here-string recovery does not repeat captures and rejects incompatible expansion snapshots', async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('saved')); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = 'copy <<<$(emit)';
  const controller = new AbortController(), reached = Promise.withResolvers<void>();
  try {
    const execution = new DurableExecution(source, { commands, fs, signal: controller.signal });
    const running = execution.run({ onBoundary: event => { if (event.kind === 'before-redirection') { reached.resolve(); return 'pause'; } } });
    const stopped = assert.rejects(running, reason => reason === controller.signal.reason);
    await reached.promise; await execution.pause(); const checkpoint = execution.snapshot();
    assert.equal(effects, 1); controller.abort(); await stopped;
    const old = JSON.parse(checkpoint); old.version = 35;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(old), { commands, fs }), /Invalid durable shell snapshot/);
    const resumed = DurableExecution.restore(source, checkpoint, { commands, fs }); await resumed.run();
    assert.equal(effects, 1); assert.equal(new TextDecoder().decode(resumed.result.stdout), 'saved\n');
    const early = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 10; count++) if ((await early.step()).kind === 'before-here-string') break;
    const invalid = JSON.parse(early.snapshot()); invalid.frames.at(-1).mode = 'fields';
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { commands, fs }), /Invalid durable shell snapshot/);
  } finally { controller.abort(); await fs.destroy(); }
});

test('sourced here-strings retain their program and pipeline input through nounset and EXIT cleanup', async () => {
  const fs = createMemoryFuseFileSystem();
  const effects: string[] = [];
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { effects.push(context.args[0]!); await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
    { name: 'record', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join('|') + '\n')); return { exitCode: 0 }; } },
  ]);
  const body = 'copy <<<$(emit seed) | while read line; do record "$line"; done; set -u; trap \'record exit "$?"\' EXIT; copy <<<$missing; record after';
  const source = 'source /program';
  await writeFuseFile(fs, '/program', new TextEncoder().encode(body));
  try {
    let execution = new DurableExecution(source, { commands, fs });
    let retained = false, offsets = 0;
    for (let count = 0; count < 180; count++) {
      const event = await execution.step();
      if (event.kind === 'source-enter') { retained = true; await writeFuseFile(fs, '/program', new TextEncoder().encode('exit 77')); }
      if (event.kind === 'before-command' && event.source === body && event.offset === body.indexOf('emit')) offsets++;
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(retained, true); assert.equal(offsets, 1); assert.deepEqual(effects, ['seed']);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'seed\nafter\nexit|0\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'missing: unbound variable\n');
    const state = JSON.parse(execution.snapshot()) as Snapshot;
    assert.equal(state.inputBytes, new TextEncoder().encode(body).length + 10);
    assert.deepEqual(Object.keys(state.descriptions).sort(), ['stderr', 'stdin', 'stdout']);
  } finally { await fs.destroy(); }
});
