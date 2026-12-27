import { getCommandArguments } from 'safe-bash-contracts';
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { FsError, mkdirFusePath, readFuseFile, removeFusePath, symlinkFusePath, writeFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution } from "./index.js";
import type { Snapshot } from "./machine.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  for (const name of ['a.txt', 'b.txt', 'c', 'star*', 'question?', '[b]', 'space name', '.hidden']) await writeFuseFile(fs, '/' + name, new Uint8Array());
  await mkdirFusePath(fs, '/dir');
  await mkdirFusePath(fs, '/.hidden-dir');
  await writeFuseFile(fs, '/dir/a.txt', new Uint8Array());
  await writeFuseFile(fs, '/dir/.hidden', new Uint8Array());
  await symlinkFusePath(fs, 'dir', '/link');
  await symlinkFusePath(fs, 'missing', '/broken');
  return fs;
}

test('raw and Unicode glob names sort by byte order without collapsing identities', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const original = fs.readdir.bind(fs);
  const names = [[255], [233], [195, 169], [196, 128], [239, 191, 189]];
  for (let index = 0; index < names.length; index++) await writeFuseFile(fs, '/' + index, new Uint8Array());
  fs.readdir = async (...args) => {
    const page = await original(...args);
    return { ...page, entries: page.entries.map(entry => ({ ...entry, name: new Uint8Array(names[Number(new TextDecoder().decode(entry.name))]!) })) };
  };
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 };
  } }]);
  const source = 'LC_ALL=C; record *; LC_ALL=C.UTF-8; record *';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 80 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    const expected = [[100, 101, 118], [195, 169], [196, 128], [233], [239, 191, 189], [255]];
    assert.deepEqual(rows, [expected, expected]);
  } finally { await fs.destroy(); }
});

test("pathname expansion restores sorted matches, dot rules, symlinks and spelled path prefixes", async () => {
  const fs = await fixture();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'record *; record .*; record *.txt [ab].txt [!a].txt; record */ */a.txt; record dir//*.txt ./*.txt; record missing* "*" star\\* "star"* [.]hidden; record .?* */* [ [ab';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 500; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [
      ['[b]', 'a.txt', 'b.txt', 'broken', 'c', 'dev', 'dir', 'link', 'question?', 'space name', 'star*'],
      ['.hidden', '.hidden-dir'], ['a.txt', 'b.txt', 'a.txt', 'b.txt', 'b.txt'], ['dev/', 'dir/', 'link/', 'dir/a.txt', 'link/a.txt'],
      ['dir//a.txt', './a.txt', './b.txt'], ['missing*', '*', 'star*', 'star*', '[.]hidden'],
      ['.hidden', '.hidden-dir', 'dev/fd', 'dev/stderr', 'dev/stdin', 'dev/stdout', 'dir/a.txt', 'link/a.txt', '[', '[ab'],
    ]);
  } finally { await fs.destroy(); }
});

test("pathname patterns retain quoted parts through splitting, parameters, vectors and substitutions", async () => {
  const fs = await fixture();
  const rows: string[][] = [];
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'pattern', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('*.txt')); return { exitCode: 0 }; } },
  ]);
  const source = 'x="*.txt"; record $x "$x"; x=a:b; IFS=:; record $x*.txt; unset IFS; record ${missing:-"*"} ${missing:-*.txt}; record $(pattern) "$(pattern)"; set -- "*.txt" "star*"; record $@ "$@"; x="\\*"; record $x; x=*.txt; export y=*.txt; record "$x" "$y"; f() { local z=*.txt; record "$z"; }; f';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 230; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(effects, 2);
    assert.deepEqual(rows, [['a.txt', 'b.txt', '*.txt'], ['a', 'b.txt'], ['*', 'a.txt', 'b.txt'], ['a.txt', 'b.txt', '*.txt'],
      ['a.txt', 'b.txt', 'star*', '*.txt', 'star*'], ['\\*'], ['*.txt', '*.txt'], ['*.txt']]);
  } finally { await fs.destroy(); }
});

test("glob snapshots retain directory results and selected cwd through namespace changes and signals", async () => {
  const fs = await fixture();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'trap "cd /dir; x=changed" USR1; x="*.txt"; record $x; record *.txt';
  let changed = false;
  let reads = 0;
  const original = fs.readdir.bind(fs);
  fs.readdir = async (...args) => { if (args[3] > 0) reads++; return original(...args); };
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind === 'after-glob-directory' && !changed) {
        await removeFusePath(fs, '/a.txt');
        await writeFuseFile(fs, '/c.txt', new Uint8Array());
        execution.deliverSignal('USR1'); changed = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.ok(changed);
    assert.equal(reads, 2);
    assert.deepEqual(rows, [['a.txt', 'b.txt'], ['a.txt']]);
  } finally { await fs.destroy(); }
});

test("glob traversal snapshots preserve earlier listings but read future directories when resumed", async () => {
  const fs = await fixture();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'record */*.txt; for path in *.txt; do record "$path"; done';
  let changed = false;
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 160; count++) {
      const event = await execution.step();
      if (event.kind === 'after-glob-directory' && !changed) {
        await mkdirFusePath(fs, '/new');
        await writeFuseFile(fs, '/new/wrong.txt', new Uint8Array());
        await writeFuseFile(fs, '/dir/new.txt', new Uint8Array());
        changed = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['dir/a.txt', 'dir/new.txt', 'link/a.txt', 'link/new.txt'], ['a.txt'], ['b.txt']]);
  } finally { await fs.destroy(); }
});

test("glob redirects reject multiple matches before opening and keep scalar documents literal", async () => {
  const fs = await fixture();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => {
    effects++; for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 };
  } }]);
  const source = 'copy >*.txt; copy >unmatched* <<EOF\n*.txt\nEOF\ncopy <unmatched* >dir/*.txt';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 180; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(effects, 2);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '*.txt: ambiguous redirect\n');
    assert.equal((await readFuseFile(fs, '/a.txt')).length, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/dir/a.txt')), '*.txt\n');
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test("live glob pauses occur before directory I/O and preserve cumulative enumeration ceilings", async () => {
  const fs = await fixture();
  let effects = 0;
  let reads = 0;
  const original = fs.readdir.bind(fs);
  fs.readdir = async (...args) => { if (args[3] > 0) reads++; return original(...args); };
  const commands = new CommandRegistry([{ name: 'record', execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = 'record *.txt; record *.txt';
  const controller = new AbortController();
  const reached = Promise.withResolvers<void>();
  const execution = new DurableExecution(source, { commands, fs, signal: controller.signal, limits: { maxGlobEntries: 13 } });
  const running = execution.run({ onBoundary: event => { if (event.kind === 'before-glob-directory') { reached.resolve(); return 'pause'; } } });
  const stopped = assert.rejects(running, reason => reason === controller.signal.reason);
  try {
    await reached.promise; await execution.pause();
    assert.equal(reads, 0);
    const checkpoint = execution.snapshot();
    controller.abort(); await stopped;
    let restored = DurableExecution.restore(source, checkpoint, { commands, fs, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, limits: { maxGlobEntries: 1000 } });
    for (let count = 0; count < 30; count++) {
      const event = await restored.step();
      restored = DurableExecution.restore(source, restored.snapshot(), { directories: restored.directories, predicateChecks: restored.predicateChecks, directoryChecks: restored.directoryChecks, descriptorResolutions: restored.descriptorResolutions, globStats: restored.globStats, invocations: restored.invocations, commands, fs, fileOpenings: restored.fileOpenings, directoryOpenings: restored.directoryOpenings });
      if (event.kind === 'after-command') break;
    }
    assert.equal(effects, 1);
    assert.equal(reads, 1);
    await assert.rejects(restored.run(), /glob|EFBIG/i);
    assert.equal(effects, 1);
    const bytes = new DurableExecution('record *', { commands, fs, limits: { maxGlobBytes: 1 } });
    await assert.rejects(bytes.run(), /glob|EFBIG/i);
    assert.equal(effects, 1);
  } finally { controller.abort(); await fs.destroy(); }
});

test("glob snapshots reject forged progress and quotation metadata before filesystem access", async () => {
  const fs = await fixture();
  const commands = new CommandRegistry();
  const source = ': *.txt';
  try {
    const execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 15; count++) if ((await execution.step()).kind === 'before-glob-directory') break;
    const checkpoint = execution.snapshot();
    for (const mutation of ['index', 'phase', 'cwd', 'owner', 'patterns', 'counter', 'limit']) {
      const state = JSON.parse(checkpoint) as Snapshot;
      const frame = state.frames.at(-1)!;
      assert.equal(frame.kind, 'glob');
      if (mutation === 'index') Object.assign(frame, { index: 999 });
      else if (mutation === 'phase') Object.assign(frame, { phase: 'other' });
      else if (mutation === 'cwd') Object.assign(frame, { cwd: 'relative' });
      else if (mutation === 'owner') state.frames.splice(-2, 1);
      else if (mutation === 'patterns') Object.assign(state.frames.at(-2)!, { patterns: [] });
      else if (mutation === 'counter') state.patternSteps = 0;
      else Reflect.deleteProperty(state.limits, 'maxGlobEntries');
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { commands, fs, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i, mutation);
    }
  } finally { await fs.destroy(); }
});

test("glob pauses retain pending directory ownership and restored listings do not repeat I/O", async () => {
  const fs = await fixture();
  const rows: string[][] = [];
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const original = fs.readdir.bind(fs);
  const close = fs.releasedir.bind(fs);
  let reads = 0, closes = 0;
  fs.readdir = async (...args) => { if (args[3] > 0) reads++; entered.resolve(); await release.promise; return original(...args); };
  fs.releasedir = async (...args) => { closes++; return close(...args); };
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'record *.txt';
  const controller = new AbortController();
  const execution = new DurableExecution(source, { commands, fs, signal: controller.signal });
  const running = execution.run();
  const stopped = assert.rejects(running, reason => reason === controller.signal.reason);
  try {
    await entered.promise;
    const paused = execution.pause();
    assert.throws(() => execution.snapshot(), /running/i);
    assert.equal(closes, 0);
    await paused; assert.equal(closes, 0);
    const checkpoint = execution.snapshot();
    const restored = DurableExecution.restore(source, checkpoint, { commands, fs, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    controller.abort(); await stopped;
    release.resolve(); await restored.run();
    assert.equal(reads, 1);
    assert.equal(closes, 1);
    assert.deepEqual(rows, [['a.txt', 'b.txt']]);
  } finally { release.resolve(); controller.abort(); await fs.destroy(); }
});

test("directory failures release handles and byte names survive directory enumeration", async () => {
  for (const invalidName of [false, true]) {
    const fs = createMemoryFuseFileSystem();
    const close = fs.releasedir.bind(fs);
    let closes = 0, effects = 0;
    fs.releasedir = async (...args) => { closes++; return close(...args); };
    const failure = new FsError('EIO');
    if (invalidName) {
      await writeFuseFile(fs, '/bad', new Uint8Array());
      const read = fs.readdir.bind(fs);
      fs.readdir = async (...args) => {
        const page = await read(...args);
        return { ...page, entries: page.entries.map(entry => ({ ...entry, name: Uint8Array.of(255) })) };
      };
    } else fs.readdir = async () => { throw failure; };
    const commands = new CommandRegistry([{ name: 'record', execute: context => { effects++; assert.deepEqual(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!]), [[100, 101, 118], [255]]); return { exitCode: 0 }; } }]);
    const execution = new DurableExecution('record *', { commands, fs });
    try {
      if (invalidName) {
        assert.equal((await execution.run()).exitCode, 0);
        assert.equal(effects, 1);
      } else {
        await assert.rejects(execution.run(), reason => reason === failure);
        await assert.rejects(execution.run());
        assert.equal(execution.executionState, 'failed');
        assert.equal(effects, 0);
      }
      assert.equal(closes, 1);
    } finally { await fs.destroy(); }
  }
});

test("glob matching preserves Unicode order, literal backslashes and quoted-only fields without filesystem calls", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const name of ['\\*', '\\test', '*', '\ue000', '😀']) await writeFuseFile(fs, '/' + name, new Uint8Array());
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  let reads = 0;
  const original = fs.readdir.bind(fs);
  fs.readdir = async (...args) => { if (args[3] > 0) reads++; return original(...args); };
  try {
    await new DurableExecution('record "*" \\* [ [ab; x="\\*"; record $x', { commands, fs }).run();
    assert.equal(reads, 0);
    assert.deepEqual(rows, [['*', '*', '[', '[ab'], ['\\*']]);
    const source = 'record \\\\*; record ?';
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 60; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows.slice(2), [['\\*', '\\test'], ['*', '\ue000', '😀']]);
  } finally { await fs.destroy(); }
});

test("glob directory cleanup errors are fatal even when their errno normally means no match", async () => {
  for (const populated of [false, true]) {
    const fs = createMemoryFuseFileSystem();
    if (populated) await writeFuseFile(fs, '/a.txt', new Uint8Array());
    const release = fs.releasedir.bind(fs);
    const reason = new FsError('ENOENT');
    let releases = 0, effects = 0;
    fs.releasedir = async (...args) => { releases++; await release(...args); throw reason; };
    const commands = new CommandRegistry([{ name: 'record', execute: () => { effects++; return { exitCode: 0 }; } }]);
    const execution = new DurableExecution('record *', { commands, fs });
    try {
      await assert.rejects(execution.run(), error => error === reason);
      await assert.rejects(execution.run(), error => error === reason);
      assert.equal(execution.executionState, 'failed');
      assert.equal(releases, 1);
      assert.equal(effects, 0);
    } finally { await fs.destroy(); }
  }
});

test("glob suffix lookup cleanup errors are fatal and released once", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/dir');
  await writeFuseFile(fs, '/dir/a.txt', new Uint8Array());
  const forget = fs.forget.bind(fs);
  const reason = new FsError('EACCES');
  const commands = new CommandRegistry();
  const execution = new DurableExecution(': */a.txt', { commands, fs });
  let failed = 0;
  try {
    for (let count = 0; count < 20; count++) {
      const event = await execution.step();
      if (event.kind !== 'before-glob-stat') continue;
      fs.forget = async (...args) => { await forget(...args); failed++; throw reason; };
      await assert.rejects(execution.run(), error => error === reason);
      const attempts = failed;
      await assert.rejects(execution.step(), error => error === reason);
      assert.equal(failed, attempts);
      assert.ok(attempts > 0);
      return;
    }
    assert.fail('No suffix check');
  } finally { fs.forget = forget; await fs.destroy(); }
});

test("glob read failures retain their primary error while releasing directory and lookup ownership", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/dir');
  const release = fs.releasedir.bind(fs), forget = fs.forget.bind(fs);
  const reason = new FsError('ENOENT');
  let reads = 0, releases = 0, forgets = 0, effects = 0;
  fs.readdir = async () => { reads++; throw reason; };
  fs.releasedir = async (...args) => { releases++; await release(...args); throw new FsError('EACCES'); };
  fs.forget = async (...args) => { forgets++; await forget(...args); throw new FsError('EIO'); };
  const commands = new CommandRegistry([{ name: 'record', execute: () => { effects++; return { exitCode: 0 }; } }]);
  const execution = new DurableExecution('record *', { commands, fs, cwd: '/dir' });
  try {
    await assert.rejects(execution.run(), error => error === reason);
    await assert.rejects(execution.run(), error => error === reason);
    assert.equal(reads, 1);
    assert.equal(releases, 1);
    assert.equal(forgets, 1);
    assert.equal(effects, 0);
  } finally { fs.forget = forget; fs.releasedir = release; await fs.destroy(); }
});

test("signals unwind glob frames without dispatching commands or changing negation twice", async () => {
  const fs = await fixture();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'trap "break" USR1; for item in one; do ! record *.txt; done; record "$?"';
  let delivered = false;
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind === 'before-glob-directory' && !delivered) { execution.deliverSignal('USR1'); delivered = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.ok(delivered);
    assert.deepEqual(rows, [['0']]);
  } finally { await fs.destroy(); }
});
