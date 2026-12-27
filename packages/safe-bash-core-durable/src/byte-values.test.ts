import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { getCommandArguments, getEnvironmentValue, setEnvironmentValue, shellValueBytes, shellValueFromBytes } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('raw substitution bytes survive variables, concatenation, positionals, locals and every checkpoint', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'raw', execute: async context => { effects++; await context.stdout.write(new Uint8Array([255, 195, 169, 128, 10, 10])); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 }; } },
  ]);
  const source = 'v=$(raw); record "$v" "pre${v}post"; set -- "$v" tail; f() { local v=$1; record "$v" "$@"; v=changed; }; f "$@"; record "$v"; v+="$v"; record "$v"';
  try {
    for (const restore of [false, true]) {
      rows.length = 0; effects = 0;
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(effects, 1);
      const raw = [255, 195, 169, 128];
      assert.deepEqual(rows, [[raw, [112, 114, 101, ...raw, 112, 111, 115, 116]], [raw, raw, [116, 97, 105, 108]], [raw], [[...raw, ...raw]]]);
    }
  } finally { await fs.destroy(); }
});

test('owned byte environments retain exact identity through prefix assignments, export and restoration', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const env: Record<string, string> = {};
  setEnvironmentValue(env, 'imported', shellValueFromBytes(new Uint8Array([254, 120])));
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push(['imported', 'copy', 'local'].map(name => {
      const value = getEnvironmentValue(context.env, name); return value === undefined ? [] : [...shellValueBytes(value)];
    })); return { exitCode: 0 };
  } }]);
  const source = 'copy=$imported; export copy; local="$copy" record; record; imported=text; record';
  try {
    let execution = new DurableExecution(source, { fs, commands, env });
    for (let count = 0; count < 160 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [[[254, 120], [254, 120], [254, 120]], [[254, 120], [254, 120], []], [[116, 101, 120, 116], [254, 120], []]]);
  } finally { await fs.destroy(); }
});

test('escape decoding and shell quoting round-trip arbitrary bytes through eval and snapshots', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 };
  } }]);
  const source = `v=$'\\xff\\xc3\\xa9\\x80'; record "$v"; q="\${v@Q}"; eval "record $q"; v='\\xffé\\x80'; v="\${v@E}"; record "$v" "\${v@U}"`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 230 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [[[255, 195, 169, 128]], [[255, 195, 169, 128]], [[255, 195, 169, 128], [255, 195, 137, 128]]]);
  } finally { await fs.destroy(); }
});

test('read retains raw byte fields and malformed multibyte input through checkpoints', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const commands = new CommandRegistry([
    { name: 'raw', execute: async context => { for (const byte of [255, 58, 195, 169, 10, 225, 128, 120]) await context.stdout.write(new Uint8Array([byte])); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 }; } },
  ]);
  const source = `raw | { IFS=: read -r a b; record "$a" "$b" "$?"; IFS= read -rn 1 a; record "$a" "$?"; }`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 240 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [[[255], [195, 169], [48]], [[225, 128, 120], [48]]]);
  } finally { await fs.destroy(); }
});

test('byte patterns and C-locale lengths and slices keep partial UTF-8 bytes', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 };
  } }]);
  const source = `v=$'\\xc3\\xa9\\xff'; LC_ALL=C; record "\${#v}" "\${v:1:1}" "\${v#?}" "\${v/%?/X}" "\${v@U}";
LC_ALL=C.UTF-8; record "\${#v}" "\${v:1:1}" "\${v#?}" "\${v/%?/X}"`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 230 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [[[51], [169], [169, 255], [195, 169, 88], [195, 169, 255]], [[50], [255], [169, 255], [195, 169, 88]]]);
  } finally { await fs.destroy(); }
});

test('read counts partial multibyte input at EOF and omits embedded NULs without losing byte progress', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  let input: number[] = [];
  const commands = new CommandRegistry([
    { name: 'raw', execute: async context => { for (const byte of input) await context.stdout.write(new Uint8Array([byte])); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 }; } },
  ]);
  const source = `raw | { IFS= read -rn 1 a; record "$a" "$?"; IFS= read -rn 1 b; record "$b" "$?"; }`;
  try {
    for (const [bytes, expected] of [
      [[225, 128], [[[225, 128], [48]], [[], [49]]]],
      [[195, 0, 169, 120], [[[195], [48]], [[169], [48]]]],
      [[225, 0, 128, 120], [[[225], [48]], [[128], [48]]]],
    ] as [number[], number[][][]][]) {
      input = bytes; rows.length = 0;
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 230 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, expected);
    }
  } finally { await fs.destroy(); }
});

test('quoted braced positional expansions preserve Bash multibyte-IFS byte splitting', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 };
  } }]);
  const source = `IFS=é; set -- é x; record "$@"; record "\${@}"; record "pre\${@@E}post"; ref=@; record "\${!ref@L}";
LC_ALL=C; record "\${@@E}"; record "$*"; LC_ALL=C.UTF-8; record "$*"`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 180 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [[[195, 169], [120]], [[195], [], [120]], [[112, 114, 101, 195], [], [120, 112, 111, 115, 116]],
      [[195], [32, 120]], [[195, 169], [120]], [[195, 169, 195, 120]], [[195, 169, 195, 169, 120]]]);
  } finally { await fs.destroy(); }
});

test('byte boundaries cannot mutate saved execution and malformed byte snapshots reject', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...getCommandArguments(context).bytes(0)!]); return { exitCode: 0 }; } }]);
  const source = `v=$'\\xff'; record "$v"`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    while (true) {
      const event = await execution.step();
      if (event.kind !== 'before-dispatch' || event.args[0] !== 'record') continue;
      assert.ok(Array.isArray(event.args[1])); event.args[1][0] = 65;
      break;
    }
    const snapshot = execution.snapshot();
    for (const bytes of [[256], [-1], [1.5], ['255'], [65], []]) {
      const invalid = JSON.parse(snapshot); invalid.variables.v = bytes;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /snapshot/i);
    }
    execution = DurableExecution.restore(source, snapshot, { fs, commands });
    await execution.run();
    assert.deepEqual(rows, [[255]]);
  } finally { await fs.destroy(); }
});

test('raw filenames, glob matches, case patterns and redirection targets survive restoration', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  // This memory backend supports UTF-8 names only. Expose a raw name at its
  // FUSE boundary while retaining real in-memory file contents and handles.
  const encoded = new TextEncoder().encode('raw-name');
  const lookup = fs.lookup.bind(fs), create = fs.create!.bind(fs), readdir = fs.readdir.bind(fs);
  let lookups = 0, creates = 0;
  fs.lookup = (parent, name, options) => {
    if (name.length === 1 && name[0] === 255) { lookups++; return lookup(parent, encoded, options); }
    return lookup(parent, name, options);
  };
  fs.create = (parent, name, ...args) => {
    assert.deepEqual([...name], [255]); creates++;
    return create(parent, encoded, ...args);
  };
  fs.readdir = async (...args) => {
    const page = await readdir(...args);
    return { ...page, entries: page.entries.map(entry => ({ ...entry,
      name: new TextDecoder().decode(entry.name) === 'raw-name' ? new Uint8Array([255]) : entry.name })) };
  };
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { await context.stdout.write(new Uint8Array([98])); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 }; } },
  ]);
  const source = `file=$'\\xff'; emit > "$file"; record *; case "$file" in $'\\xff') record hit;; esac; copy <"$file"`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 190 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0, new TextDecoder().decode(execution.result.stderr));
    assert.deepEqual(rows, [[[100, 101, 118], [255]], [[104, 105, 116]]]); assert.deepEqual([...execution.result.stdout], [98]);
    assert.ok(lookups >= 2); assert.equal(creates, 1);
  } finally { await fs.destroy(); }
});

test('read accepts raw delimiter bytes in separate and attached options across restoration', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 };
  } }]);
  const source = `IFS= read -rd $'\\xff' x <<<$'a\\xffb'; record "$x" "$?"; IFS= read -rd$'\\xfe' x <<<$'c\\xfed'; record "$x" "$?"`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [[[97], [48]], [[99], [48]]]);
  } finally { await fs.destroy(); }
});

test('selected substring and read locales remain fixed through signal changes and restore', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 }; } }]);
  const source = `LC_ALL=C; v=é; trap 'LC_ALL=C.UTF-8' USR1; record "\${v:1:1}"; LC_ALL=C; IFS= read -rn1 x <<<é; record "$x"`;
  let signals = 0;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 210 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-parameter-slice' || event.kind === 'before-read' && signals === 1) { signals++; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signals, 2);
    assert.deepEqual(rows, [[[169]], [[195]]]);
  } finally { await fs.destroy(); }
});

test('raw invalid names and control operands retain diagnostic bytes and shell statuses', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `v=$'\\xff'; "$v"; export "$v"; f() { local "$v"; }; f; IFS= read -r "$v" <<<x; unset "$v"; exit "$v"`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 2);
    const bytes = execution.result.stderr;
    assert.equal([...bytes].filter(byte => byte === 255).length, 5);
    assert.equal(new TextDecoder().decode(bytes).includes('255'), false);
    assert.equal(new TextDecoder().decode(bytes).includes('numeric argument required'), true);
  } finally { await fs.destroy(); }
});

test('nested pipeline snapshots reject forged byte arguments and environments before invocation', async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = `TOKEN=$'\\xfe' record $'\\xff' | :`;
  try {
    const execution = new DurableExecution(source, { fs, commands });
    while ((await execution.step()).kind !== 'before-invocation') {}
    const saved = execution.snapshot();
    for (const mutation of ['command', 'argument', 'environment', 'assignment', 'saved-variable']) {
      const state = JSON.parse(saved) as Snapshot;
      const task = Object.values(state.tasks).find(task => task.frames.some(frame => frame.kind === 'simple' && frame.invocation))!;
      const frame = task.frames.find(frame => frame.kind === 'simple' && frame.invocation)!;
      assert.equal(frame.kind, 'simple');
      if (mutation === 'command') frame.args[0] = [255];
      else if (mutation === 'argument') frame.args[1] = [65];
      else if (mutation === 'environment') frame.invocation!.context.env.find(entry => entry.name === 'TOKEN')!.value = [256];
      else if (mutation === 'assignment') frame.assignments.TOKEN = [-1];
      else {
        const scope = task.frames.find(frame => frame.kind === 'pipeline')!;
        assert.equal(scope.kind, 'pipeline'); scope.saved.variables.TOKEN = [1.5];
      }
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
    assert.equal(effects, 0);
    await execution.run(); assert.equal(effects, 1);
  } finally { await fs.destroy(); }
});

test('parameter error messages and invalid indirect names retain raw bytes through unwind', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  try {
    for (const [source, status] of [[`v=$'\\xff'; : "\${missing?$v}"`, 127], [`v=$'\\xff'; : "\${!v}"`, 1]] as const) {
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, status);
      assert.equal([...execution.result.stderr].filter(byte => byte === 255).length, 1);
      assert.equal(new TextDecoder().decode(execution.result.stderr).includes('255'), false);
    }
  } finally { await fs.destroy(); }
});

test('malformed pattern operands select byte matching while lengths retain valid multibyte characters', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 };
  } }]);
  const source = `LC_ALL=C.UTF-8; v=$'\\xc3\\xa9\\xff'; record "\${#v}" "\${v#?}" "\${v//?/X}";
v=é; p=$'[!\\xff]'; record "\${v#$p}" "\${v//$p/X}";
for v in $'\\xf4\\x90\\x80\\x80' $'\\xf8\\x88\\x80\\x80\\x80' $'\\xfd\\xbf\\xbf\\xbf\\xbf\\xbf'; do
record "\${#v}" "\${v:1:1}" "\${v#?}" "\${v//?/X}";
done`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [[[50], [169, 255], [88, 88, 88]], [[169], [88, 88]],
      [[49], [], [], [88]], [[49], [], [], [88]], [[49], [], [], [88]]]);
  } finally { await fs.destroy(); }
});

test('case conversion retains Bash partial decoder state and explicit-pattern advancement', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 };
  } }]);
  const source = `LC_ALL=C.UTF-8; for v in $'\\xe1\\x80' $'a\\xe1\\x80' $'\\xe1\\x80x' $'\\xf0\\x90\\x80'; do
record "\${v@U}" "\${v@u}" "\${v^^}" "\${v^}" "\${v^^?}" "\${v^?}";
done`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 430 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [
      [[225,225,128,128], [225,225,128,128], [225,225,128,128], [225,225,128,128], [225,128], [225,128]],
      [[65,225,225,128,128], [65,225,225,128,128], [65,225,225,128,128], [65,225,225,128,128], [65,225,128], [65,225,128]],
      [[225,128,88], [225,128,120], [225,128,88], [225,128,120], [225,128,88], [225,128,120]],
      [[240,240,144,128,144,128], [240,240,144,128,144,128], [240,240,144,128,144,128], [240,240,144,128,144,128], [240,144,128], [240,144,128]],
    ]);
  } finally { await fs.destroy(); }
});

test('extended multibyte reads and bracket endpoints survive streaming checkpoint boundaries', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const values = [[244,144,128,128], [248,136,128,128,128], [253,191,191,191,191,191]];
  const commands = new CommandRegistry([
    { name: 'produce', execute: async context => { for (const value of values) for (const byte of value) await context.stdout.write(new Uint8Array([byte])); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 }; } },
  ]);
  const source = `LC_ALL=C.UTF-8; produce | { for i in 1 2 3; do IFS= read -rn1 v; record "$v" "$?"; done; };
v=$'\\xf4\\x90\\x80\\x80'; p=$'[\\xf4\\x91\\x80\\x80]'; record "\${v#$p}"; p=$'[\\xf4\\x90\\x80\\x80]'; record "\${v#$p}"`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [...values.map(value => [value, [48]]), [values[0]], [[]]]);
  } finally { await fs.destroy(); }
});

test('global replacement reselects multibyte matching after invalid bytes and splitting recognizes raw IFS bytes', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 };
  } }]);
  const source = `LC_ALL=C.UTF-8; v=$'\\xe1\\x80\\xc3\\xa9'; record "\${v//?/X}";
IFS=é; v=$'\\xc3'; record $v; v=$'\\xff\\xc3'; record $v; v=$'\\xa9'; record $v`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [[[88,88,88]], [[]], [[255]], [[]]]);
  } finally { await fs.destroy(); }
});
