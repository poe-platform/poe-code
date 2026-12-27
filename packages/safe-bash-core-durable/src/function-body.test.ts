import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

test('function-definition redirects expand at each call and retain completed targets across restore', async () => {
  const fs = createMemoryFuseFileSystem();
  const targets: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'target', execute: async context => { targets.push([...context.args]); await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
    { name: 'record', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join('|') + '\n')); return { exitCode: 0 }; } },
  ]);
  const source = 'f(){ record "$1" "$x"; return 7; } >>$(target "$1" "$x"); x=one; f /out; x=two; f /out; record "$?"';
  await writeFuseFile(fs, '/out', new TextEncoder().encode('old\n'));
  try {
    let execution = new DurableExecution(source, { commands, fs });
    let defined = false, redirects = 0;
    for (let count = 0; count < 160; count++) {
      const event = await execution.step();
      if (event.kind === 'after-command' && event.offset === 0) {
        defined = true;
        assert.deepEqual(targets, []);
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'old\n');
      }
      if (event.kind === 'before-redirection') redirects++;
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(defined, true); assert.equal(redirects, 2);
    assert.deepEqual(targets, [['/out', 'one'], ['/out', 'two']]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'old\n/out|one\n/out|two\n');
    assert.equal(new TextDecoder().decode(execution.result.stdout), '7\n');
    assert.equal(execution.result.stderr.length, 0); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('function here-documents see installed arguments and temporary prefix bindings at each call', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'f(){ read value; record "$value" "$1" "$x"; } <<END\n$1:$x\nEND\nx=global; x=temp f arg; f next; record "$x" "$value"';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    let documents = 0;
    for (let count = 0; count < 120; count++) {
      const event = await execution.step();
      if (event.kind === 'before-here-document') documents++;
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['arg:temp', 'arg', 'temp'], ['next:global', 'next', 'global'], ['global', 'next:global']]);
    assert.equal(documents, 2); assert.equal(execution.result.stderr.length, 0); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('redefined functions retain active body redirections and restore caller file descriptions', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'record', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join('|') + '\n')); return { exitCode: 0 }; } }]);
  const source = 'f(){ local x="$1"; f(){ record new "$1"; } >/new; f nested; record old "$x"; } >>/old; f original; f last; record after';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 160; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/old')), 'old|original\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/new')), 'new|last\n');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'after\n');
    assert.equal(execution.result.stderr.length, 0); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('subshell function bodies isolate state and preserve return or exit status through EXIT cleanup', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'record', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join('|') + '\n')); return { exitCode: 0 }; } }]);
  try {
    for (const transfer of ['return 7', 'exit 9']) {
      const source = 'x=root; f() (local x=child; record "$x" "$1"; trap \'record exit "$x" "$?"\' EXIT; ' + transfer + '; record wrong) >/out; f arg; record "$?" "$x" "$#"';
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 120; count++) {
        const event = await execution.step();
        if (event.kind === 'trap-enter' && transfer === 'return 7') {
          const invalid = JSON.parse(execution.snapshot());
          invalid.frames.find((frame: { kind: string }) => frame.kind === 'unwind').target = invalid.frames.findIndex((frame: { kind: string }) => frame.kind === 'call');
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid durable shell snapshot/);
        }
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      const status = transfer.endsWith('7') ? 7 : 9;
      assert.equal(execution.executionState, 'finished');
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'child|arg\nexit|child|' + status + '\n');
      assert.equal(new TextDecoder().decode(execution.result.stdout), status + '|root|0\n');
      assert.equal(execution.result.stderr.length, 0); assert.equal(execution.files.size, 0);
    }
  } finally { await fs.destroy(); }
});

test('a live pause before a function redirect retains its selected target and original command ceiling', async () => {
  const fs = createMemoryFuseFileSystem();
  let targets = 0, effects = 0;
  const commands = new CommandRegistry([
    { name: 'target', execute: async context => { targets++; await context.stdout.write(new TextEncoder().encode('/out')); return { exitCode: 0 }; } },
    { name: 'effect', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('done')); return { exitCode: 0 }; } },
  ]);
  const source = 'f(){ effect; } >$(target); f';
  const controller = new AbortController(), reached = Promise.withResolvers<void>();
  try {
    const execution = new DurableExecution(source, { commands, fs, signal: controller.signal, limits: { maxCommands: 5 } });
    const running = execution.run({ onBoundary: event => { if (event.kind === 'before-redirection') { reached.resolve(); return 'pause'; } } });
    const stopped = assert.rejects(running, reason => reason === controller.signal.reason);
    await reached.promise; await execution.pause();
    const checkpoint = execution.snapshot();
    assert.equal(targets, 1); assert.equal(effects, 0); assert.equal(execution.files.size, 0);
    controller.abort(); await stopped;
    const restored = DurableExecution.restore(source, checkpoint, { commands, fs, limits: { maxCommands: 100 } });
    await restored.run();
    assert.equal(targets, 1); assert.equal(effects, 1);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'done');
    assert.equal(JSON.parse(restored.snapshot()).limits.maxCommands, 5);
    assert.equal(restored.files.size, 0);
  } finally { controller.abort(); await fs.destroy(); }
});

test('function-body admission and checkpoint validation reject before truncating output', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { assert.fail('disallowed body ran'); } }]);
  const source = 'f(){ effect; } >/out; f';
  await writeFuseFile(fs, '/out', new TextEncoder().encode('retained'));
  try {
    const execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 20; count++) {
      const event = await execution.step();
      if (event.kind === 'before-command' && event.offset === source.indexOf('{')) break;
    }
    const checkpoint = execution.snapshot();
    const state = JSON.parse(checkpoint);
    assert.equal(state.commands, 2);
    const old = JSON.parse(checkpoint); old.version = 34;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(old), { commands, fs }), /Invalid durable shell snapshot/);
    const tampered = JSON.parse(checkpoint); tampered.frames.find((frame: { kind: string }) => frame.kind === 'call').body = 0;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(tampered), { commands, fs }), /Invalid durable shell snapshot/);
    const limited = DurableExecution.restore(source, checkpoint, { commands, fs, limits: { maxCommands: 2 } });
    await assert.rejects(limited.run(), /command limit/i);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'retained');
  } finally { await fs.destroy(); }
});

test('retained function definitions keep selected redirection targets across signals and source mutation', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'record', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join('|') + '\n')); return { exitCode: 0 }; } }]);
  const body = 'target=/one; f(){ record "$x" "$1"; return 4; } >"$target"; x=before; f first; record "$?"; f second; record "$?"';
  const source = 'trap "target=/two; x=signal" USR1; source /program';
  await writeFuseFile(fs, '/program', new TextEncoder().encode(body));
  try {
    let execution = new DurableExecution(source, { commands, fs });
    let sent = false, retained = false;
    for (let count = 0; count < 180; count++) {
      const event = await execution.step();
      if (event.kind === 'source-enter') { await writeFuseFile(fs, '/program', new TextEncoder().encode('exit 77')); retained = true; }
      if (event.kind === 'before-redirection' && !sent) {
        assert.equal(event.source, body); assert.equal(event.offset, body.indexOf('{')); assert.equal(event.target, '/one');
        execution.deliverSignal('USR1'); sent = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(sent && retained, true);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/one')), 'signal|first\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/two')), 'signal|second\n');
    assert.equal(new TextDecoder().decode(execution.result.stdout), '4\n4\n');
    assert.equal(execution.result.stderr.length, 0); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('recursive function redirects preserve outer descriptions and dynamically scoped locals', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([
    { name: 'outer', execute: context => ({ exitCode: Number(context.args[0] !== 'outer') }) },
    { name: 'record', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join('|') + '\n')); return { exitCode: 0 }; } },
  ]);
  const source = 'label=root; f(){ local label="$1"; if outer "$1"; then f inner; fi; record "$label"; } >>/out; f outer; record "$label"';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 160; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'inner\nouter\n');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'root\n');
    assert.equal(execution.result.stderr.length, 0); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('inherited returns run child EXIT handlers in substitutions and pipeline stages', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'record', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join('|') + '\n')); return { exitCode: 0 }; } }]);
  const fixtures = [
    ['f(){ record "$(trap \'record exit "$?"\' EXIT; return 7)"; }; f', 'exit|7\n'],
    ['f(){ : | { trap \'record exit "$?"\' EXIT; return 9; }; record "$?"; }; f', 'exit|9\n9\n'],
  ];
  try {
    for (const [source, expected] of fixtures) {
      let execution = new DurableExecution(source!, { commands, fs });
      for (let count = 0; count < 160; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source!, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished');
      assert.equal(new TextDecoder().decode(execution.result.stdout), expected);
      assert.equal(execution.result.stderr.length, 0);
    }
  } finally { await fs.destroy(); }
});

test('function keyword accepts a subshell body with or without empty header parentheses', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  try {
    for (const header of ['function f', 'function f()', 'f()']) {
      const source = header + ' ( record "$1"; ); f arg';
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 50; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished');
      assert.equal(execution.result.stderr.length, 0);
    }
    assert.deepEqual(rows, [['arg'], ['arg'], ['arg']]);
    for (const source of ['f(arg) { record wrong; }', 'f >/out () { record wrong; }', 'function f () ()']) {
      assert.throws(() => new DurableExecution(source, { commands, fs }), SyntaxError);
    }
  } finally { await fs.destroy(); }
});
