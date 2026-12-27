import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('backtick words preserve recorded quote removal, nested expansion and empty fields across restore', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [], effects: string[] = [];
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { effects.push(context.args[0] ?? ''); await context.stdout.write(new TextEncoder().encode(context.args[0] ?? '')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const fixtures: [string, string[], string[]][] = [
    ['record `emit hi`', ['hi'], ['hi']],
    ['record "pre`emit a`post"', ['preapost'], ['a']],
    ["record `emit '$x'`", ['$x'], ['$x']],
    ['record `emit "\\$x"`', ['outer'], ['outer']],
    ['record "`emit \\"$x\\"`"', ['outer'], ['outer']],
    ['record `emit \\"$x\\"`', ['"outer"'], ['"outer"']],
    ['record `emit \\\\q`', ['q'], ['q']],
    ['record `emit \\q`', ['q'], ['q']],
    ['record `emit a\\\nb`', ['ab'], ['ab']],
    ['record `emit \\`emit nested\\``', ['nested'], ['nested', 'nested']],
    ['record `emit "$(emit inside)"`', ['inside'], ['inside', 'inside']],
    ['record "$(emit `emit inside`)"', ['inside'], ['inside', 'inside']],
    ['record `` pre``post "``"', ['prepost', ''], []],
    ['record `   `', [], []],
    ['record "`# comment`"', [''], []],
    ['record "$((`emit 2`+3))"', ['5'], ['2']],
    ['record "${missing:-`emit \\"$x\\"`}"', ['"outer"'], ['"outer"']],
    ['record "${missing:-"`emit \\"$x\\"`"}"', ['"outer"'], ['"outer"']],
    ['record ${missing:-"`emit \\"$x\\"`"}', ['outer'], ['outer']],
    ["record \"${missing:-$'`emit yes`'}\"", ['yes'], ['yes']],
    ['record "${x#"`emit \\"outer\\"`"}"', [''], ['outer']],
  ];
  try {
    for (const [body, expected, emissions] of fixtures) {
      rows.length = 0; effects.length = 0;
      const source = 'x=outer; ' + body;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 100; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished', body);
      assert.equal(execution.result.stderr.length, 0, body);
      assert.deepEqual(rows, [expected], body); assert.deepEqual(effects, emissions, body);
    }
  } finally { await fs.destroy(); }
});

test('nested backticks retain original offsets, completed captures and lazy branches', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [], effects: string[] = [], offsets: number[] = [];
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { effects.push(context.args[0]!); await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'record pre`emit one`mid`emit \\`emit two\\``post "$(emit three)"; present=yes; record "${present:-`emit wrong`}"';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 120; count++) {
      const event = await execution.step();
      if (event.kind === 'before-command' && source.startsWith('emit', event.offset)) { assert.equal(event.source, source); offsets.push(event.offset); }
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['preonemidtwopost', 'three'], ['yes']]);
    assert.deepEqual(effects, ['one', 'two', 'two', 'three']);
    assert.deepEqual(offsets, [source.indexOf('emit one'), source.indexOf('emit \\`'), source.indexOf('emit two'), source.indexOf('emit three')]);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('backtick bodies have independent here-document queues and delimiters remain literal', async () => {
  const fs = createMemoryFuseFileSystem();
  const effects: string[] = [];
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { effects.push(context.args[0]!); await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
    { name: 'record', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join('|') + '\n')); return { exitCode: 0 }; } },
  ]);
  const source = 'x=outer; record "`copy <<\'INNER\'\na\\\nb\nINNER\n`" <<OUTER\nunused\nOUTER\ncopy <<END\n`emit \\"$x\\"`\nEND\ncopy <<`emit never`\n$x\n`emit never`';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 140; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'ab\n"outer"\nouter\n');
    assert.deepEqual(effects, ['"outer"']); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('backticks retain sourced code, child EXIT handlers and word progress across signals', async () => {
  const fs = createMemoryFuseFileSystem();
  const effects: string[] = [], rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { effects.push(context.args[0]!); await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
    { name: 'record', execute: async context => { rows.push([...context.args]); await context.stdout.write(new TextEncoder().encode(context.args.join('|') + '\n')); return { exitCode: 0 }; } },
  ]);
  const body = 'x=root; f(){ local x=local; record "`x=child; trap \'emit exit\' EXIT; emit "$x"; return 7`" "$x"; }; f; record "$x"; record "`emit one`-`emit two`" "$x"';
  const source = 'trap "x=signal" USR1; source /program >/out';
  await writeFuseFile(fs, '/program', new TextEncoder().encode(body));
  try {
    let execution = new DurableExecution(source, { commands, fs });
    let retained = false, sent = false;
    for (let count = 0; count < 220; count++) {
      const event = await execution.step();
      if (event.kind === 'source-enter') { await writeFuseFile(fs, '/program', new TextEncoder().encode('exit 77')); retained = true; }
      if (event.kind === 'substitution-enter' && effects.at(-1) === 'one' && !sent) { execution.deliverSignal('USR1'); sent = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(retained && sent, true);
    assert.deepEqual(effects, ['child', 'exit', 'one', 'two']);
    assert.deepEqual(rows, [['childexit', 'local'], ['root'], ['one-two', 'signal']]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'childexit|local\nroot\none-two|signal\n');
    assert.equal(execution.result.stderr.length, 0); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('live backtick recovery retains the first capture and enforces the original ceilings', async () => {
  const fs = createMemoryFuseFileSystem();
  const effects: string[] = [], rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { effects.push(context.args[0]!); await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'record "`emit one`:`emit two`"';
  const controller = new AbortController(), reached = Promise.withResolvers<void>();
  try {
    const execution = new DurableExecution(source, { commands, fs, signal: controller.signal, limits: { maxCommands: 3, maxOutputBytes: 6 } });
    const running = execution.run({ onBoundary: event => { if (event.kind === 'substitution-enter' && effects.length === 1) { reached.resolve(); return 'pause'; } } });
    const stopped = assert.rejects(running, reason => reason === controller.signal.reason);
    await reached.promise; await execution.pause(); const checkpoint = execution.snapshot();
    assert.deepEqual(effects, ['one']); assert.deepEqual(rows, []);
    const old = JSON.parse(checkpoint); old.version = 36;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(old), { commands, fs }), /Invalid durable shell snapshot/);
    const invalid = JSON.parse(checkpoint); invalid.frames.at(-1).body = 0;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { commands, fs }), /Invalid durable shell snapshot/);
    controller.abort(); await stopped;
    const resumed = DurableExecution.restore(source, checkpoint, { commands, fs, limits: { maxCommands: 100, maxOutputBytes: 100 } });
    await resumed.run();
    assert.deepEqual(effects, ['one', 'two']); assert.deepEqual(rows, [['one:two']]);
    const state = JSON.parse(resumed.snapshot()) as Snapshot;
    assert.equal(state.limits.maxCommands, 3); assert.equal(state.limits.maxOutputBytes, 6); assert.equal(state.outputBytes, 6);
  } finally { controller.abort(); await fs.destroy(); }
});

test('malformed or excessive backtick nesting rejects before any host command runs', async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } }]);
  try {
    for (const source of ['effect; : `effect', 'effect; : `effect \\`', "effect; : `effect 'a`b'`"]) {
      assert.throws(() => new DurableExecution(source, { commands, fs }), SyntaxError, source);
    }
    const nested = ': `effect \\`effect\\``';
    await assert.rejects(new DurableExecution(nested, { commands, fs, limits: { maxSyntaxDepth: 1 } }).run(), /Syntax depth limit/);
    assert.equal(effects, 0);
  } finally { await fs.destroy(); }
});
