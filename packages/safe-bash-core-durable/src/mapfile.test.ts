import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDeviceFuseFileSystem, statFusePath, type FuseDescriptorSource, createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

const cases: { source: string; input: string | Uint8Array; rows: string[][]; status?: number; diagnostic?: string }[] = [
  { source: "mapfile -tc1 -C 'record ${a[1/0]}' a; record \"$?\" \"${a[@]}\"", input: 'one\n', rows: [], status: 1, diagnostic: 'division by' },
  { source: "trap 'record exit' EXIT; mapfile -tc1 -C 'record $((1/0))' a; record after", input: 'one\n', rows: [['after'], ['exit']], diagnostic: 'division by' },
  { source: "mapfile -tc1 -C 'record $((1/0))' a; record \"$?\" \"${a[@]}\"", input: 'one\n', rows: [['0', 'one']], diagnostic: 'division by' },
  { source: 'cb(){ record unexpected; }; mapfile -t -Ccb a; record "${a[@]}"', input: 'one\ntwo\n', rows: [['one', 'two']] },
  { source: 'set -e; cb(){ return 7; }; mapfile -tc1 -Ccb a || record or; record after', input: 'one\n', rows: [], status: 7 },
  { source: 'set -e; cb(){ return 7; }; if mapfile -tc1 -Ccb a; then record yes; fi', input: 'one\n', rows: [], status: 7 },
  { source: 'set -u; cb(){ record "$missing"; }; mapfile -tc1 -Ccb a', input: 'one\n', rows: [], status: 127, diagnostic: 'missing: unbound variable' },
  { source: 'cb(){ unset a; a=(new); }; mapfile -tc1 -Ccb a; record "${a[@]}"', input: 'one\ntwo\n', rows: [['new']] },
  { source: 'cb(){ a=(new); }; mapfile -tc1 -Ccb a; record "${a[@]}"', input: 'one\ntwo\n', rows: [['new', 'two']] },
  { source: 'cb(){ local a=local; unset a; }; mapfile -tc1 -Ccb a; record "${a[@]}"', input: 'one\ntwo\n', rows: [['one', 'two']] },
  { source: "cb(){ unset 'a[@]'; }; mapfile -tc1 -Ccb a; record \"${a[@]}\"", input: 'one\ntwo\n', rows: [['two']] },
  { source: 'cb(){ (unset a); }; mapfile -tc1 -Ccb a; record "${a[@]}"', input: 'one\ntwo\n', rows: [['one', 'two']] },
  { source: 'cb(){ record "$1" "$2"; }; mapfile -c2 -O3 -Ccb a; record "${a[@]}"', input: 'one\ntwo\nthree', rows: [['4', 'two\n'], ['one\n', 'two\n', 'three']] },
  { source: 'mapfile -t a extra ignored; record "${a[@]}"', input: 'one\n', rows: [['one']] },
  { source: 'mapfile -t __proto__; record "${__proto__[@]}"', input: 'one\n', rows: [['one']] },
  { source: 'mapfile -n " +1 " -s " -0 " -c2147483648 -t a; read tail; record "${a[@]}" "$tail"', input: 'one\ntwo\n', rows: [['one', 'two']] },
  { source: 'cb(){ return 7; }; mapfile -tc1 -Ccb a; record "$?" "${a[@]}"', input: 'one\ntwo\n', rows: [['0', 'one', 'two']] },
  { source: 'set -e; cb(){ return 7; }; mapfile -tc1 -Ccb a; record after', input: 'one\ntwo\n', rows: [], status: 7 },
  { source: 'set -e; cb(){ return 7; }; ! mapfile -tc1 -Ccb a; record after', input: 'one\ntwo\n', rows: [], status: 7 },
  { source: "mapfile -tc1 -C 'exit 7 #' a; record after", input: 'one\ntwo\n', rows: [], status: 7 },
  { source: "f(){ mapfile -tc1 -C 'return 7 #' a; record inside; }; f; record outside \"$?\" \"${a[@]}\"", input: 'one\ntwo\n', rows: [['outside', '7']] },
  { source: "mapfile -tc1 -C 'if' a; record \"$?\" \"${a[@]}\"", input: 'one\ntwo\n', rows: [['0', 'one', 'two']], diagnostic: 'eval:' },
  { source: "mapfile -tc1 -C 'record ${missing:?bad}' a; record after", input: 'one\ntwo\n', rows: [], status: 127, diagnostic: 'missing: bad' },
  { source: "mapfile -tc1 -C '' a; record \"$?\" \"${a[@]}\"", input: 'one\ntwo\n', rows: [['0', 'one', 'two']], diagnostic: 'command not found' },
  { source: 'cb(){ unset a; }; mapfile -tc1 -Ccb a; record "$?" "${a[@]}"', input: 'one\ntwo\n', rows: [['0']] },
  { source: 'mapfile -t -O4294967295 a; record "${!a[@]}" "${a[@]}"', input: 'one\ntwo\n', rows: [['0', '4294967295', 'two', 'one']] },
  { source: 'mapfile -s4 -t a; record "${a[@]}"', input: 'one\ntwo\n', rows: [[]] },
  { source: 'mapfile -t a; record "${a[@]}"', input: 'one\ntwo\n', rows: [['one', 'two']] },
  { source: 'mapfile a; record "${a[@]}"', input: 'one\ntwo', rows: [['one\n', 'two']] },
  { source: 'a=(old stale tail); mapfile -t a; record "${a[@]}"', input: 'new\n', rows: [['new']] },
  { source: 'a=(old stale tail); mapfile -O1 -t a; record "${a[@]}"', input: 'new\n', rows: [['old', 'new', 'tail']] },
  { source: 'a=(old stale tail); mapfile -O0 -t a; record "${a[@]}"', input: 'new\n', rows: [['new', 'stale', 'tail']] },
  { source: 'mapfile -n1 -s1 -t a; read rest; record "${a[@]}" "$rest"', input: 'one\ntwo\nthree\n', rows: [['two', 'three']] },
  { source: 'readarray -td: a; record "${a[@]}"', input: 'one:two:tail', rows: [['one', 'two', 'tail']] },
  { source: "mapfile -d '' -t a; record \"${a[@]}\"", input: Uint8Array.of(97, 0, 98, 0), rows: [['a', 'b']] },
  { source: 'mapfile a; record "${a[@]}"', input: Uint8Array.of(97, 0, 98, 10, 99, 10), rows: [['a', 'c\n']] },
  { source: 'mapfile; record "${MAPFILE[@]}"', input: '', rows: [[]] },
  { source: 'cb(){ record callback "$1" "$2" "${#a[@]}"; }; mapfile -tc1 -Ccb a; record array "${a[@]}"', input: 'one\ntwo\n', rows: [['callback', '0', 'one', '0'], ['callback', '1', 'two', '1'], ['array', 'one', 'two']] },
  { source: 'cb(){ read ignored; record skip "$ignored"; }; mapfile -t -Ccb -c1 a; record array "${a[@]}"', input: 'one\ntwo\nthree\nfour\n', rows: [['skip', 'two'], ['skip', 'four'], ['array', 'one', 'three']] },
  { source: 'a=old; cb(){ record "$p" "$1" "$2"; }; p=ok a=temp mapfile -tc1 -Ccb a; record "$a" "${p-unset}"', input: 'new\n', rows: [['ok', '0', 'new'], ['old', 'unset']] },
];

for (const entry of cases) test('mapfile retains records, callbacks and assignments at every boundary: ' + entry.source, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(entry.source, { fs, commands, stdin: entry.input });
  try {
    for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(entry.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, entry.status ?? 0);
    const diagnostic = new TextDecoder().decode(execution.result.stderr);
    if (entry.diagnostic) assert.ok(diagnostic.includes(entry.diagnostic), diagnostic); else assert.equal(diagnostic, '');
    assert.deepEqual(rows, entry.rows);
  } finally { await fs.destroy(); }
});

for (const options of ['-n-1', '-O-1', '-c0', '-c4294967296', '-n4294967296', '-s4294967296', '-O4294967296', '-u2147483648', '-u9 -u0', '-u9 -z', '-n " 1"', 'bad-name', "'a[0]'", '-z', '-C']) test('mapfile rejects invalid options before consuming or clearing input: ' + options, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'a=(old tail); mapfile ' + options + '; record "$?" "${a[@]}"; read rest; record "$rest"';
  let execution = new DurableExecution(source, { fs, commands, stdin: 'unread\n' });
  try {
    for (let count = 0; count < 180 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [[options === '-z' || options === '-C' ? '2' : '1', 'old', 'tail'], ['unread']]);
    assert.ok(execution.result.stderr.length > 0);
  } finally { await fs.destroy(); }
});

for (const origin of ['', '-O0']) test('mapfile rejects associative destinations without consuming input: ' + origin, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'declare -A a=([key]=old); mapfile ' + origin + ' a; record "$?" "${a[@]}"; read rest; record "$rest"';
  let execution = new DurableExecution(source, { fs, commands, stdin: 'unread\n' });
  try {
    for (let count = 0; count < 180 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['1', 'old'], ['unread']]);
    assert.ok(new TextDecoder().decode(execution.result.stderr).includes('not an indexed array'));
  } finally { await fs.destroy(); }
});

for (const callback of [true, false]) test('mapfile discards regular-file read-ahead at callback and completion: ' + callback, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await writeFuseFile(fs, '/input', new TextEncoder().encode('one\nold\ntail\n'));
  let mutations = 0;
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'mutate', execute: async () => { mutations++; await writeFuseFile(fs, '/input', new TextEncoder().encode('one\nnew\ntail\n')); return { exitCode: 0 }; } },
  ]);
  const source = callback ? '{ mapfile -tc1 -Cmutate a; record "${a[@]}"; } </input'
    : '{ mapfile -n1 -t a; mutate; read tail; record "${a[@]}" "$tail"; } </input';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.stderr.length, 0);
    assert.deepEqual(rows, [callback ? ['one', 'new', 'tail'] : ['one', 'new']]); assert.equal(mutations, callback ? 3 : 1);
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('mapfile streams through bounded concurrent pipelines and shares unread input with callback commands', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let emitted = 0;
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'emit', execute: async context => { emitted++; await context.stdout.write(new TextEncoder().encode('one\ntwo\nthree\nfour\n')); return { exitCode: 0 }; } },
  ]);
  const source = 'cb(){ read -r ignored; record "$ignored"; }; emit | { mapfile -tc1 -Ccb a; record "${a[@]}"; }; record "${a[@]}"';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 3 } });
  try {
    for (let count = 0; count < 650 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.stderr.length, 0);
    assert.deepEqual(rows, [['two'], ['four'], ['one', 'three'], []]); assert.equal(emitted, 1);
  } finally { await fs.destroy(); }
});

for (const callback of [false, true]) test('mapfile and nested read share the cumulative retained-input limit: ' + callback, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = callback ? 'cb(){ read x; }; mapfile -tc1 -Ccb a' : 'mapfile -t a';
  let execution = new DurableExecution(source, { fs, commands, stdin: callback ? 'abc\ndef\n' : 'abcdef\n', limits: { maxReadBytes: 5 } });
  try {
    await assert.rejects(async () => {
      for (let count = 0; count < 120 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
    }, /Read byte limit exceeded/);
  } finally { await fs.destroy(); }
});

for (const key of [null, '0']) test('mapfile preserves a destination replaced by a signal at an assignment boundary: ' + key, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `trap 'unset a; declare -A a=([key]=kept)' USR1; mapfile -t a`;
  let execution = new DurableExecution(source, { fs, commands, stdin: 'one\ntwo\n' }), signalled = false;
  try {
    for (let count = 0; count < 220 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'before-array-assignment' && event.key === key) { signalled = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true); assert.equal(execution.result.exitCode, key === null ? 1 : 0);
    assert.deepEqual(JSON.parse(execution.snapshot()).variables.a, { kind: 'associative', elements: [['key', 'kept']] });
  } finally { await fs.destroy(); }
});

test('mapfile retains raw bytes through callback source quoting and array assignment', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'cb(){ seen[$1]=$2; }; mapfile -tc1 -Ccb a';
  let execution = new DurableExecution(source, { fs, commands, stdin: Uint8Array.of(255, 39, 92, 36, 10, 254, 10) });
  try {
    for (let count = 0; count < 220 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.stderr.length, 0);
    const state = JSON.parse(execution.snapshot());
    assert.deepEqual(state.variables.a, { kind: 'indexed', elements: [['0', [255, 39, 92, 36]], ['1', [254]]] });
    assert.deepEqual(state.variables.seen, state.variables.a);
  } finally { await fs.destroy(); }
});

test('mapfile retains partial records across input chunks and restores skip progress', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const line = 'x'.repeat(65537), source = 'mapfile -s1 -t a';
  let execution = new DurableExecution(source, { fs, commands, stdin: line + '\n' + line + '\ntail' });
  try {
    for (let count = 0; count < 90 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.stderr.length, 0);
    assert.deepEqual(JSON.parse(execution.snapshot()).variables.a, { kind: 'indexed', elements: [['0', line], ['1', 'tail']] });
  } finally { await fs.destroy(); }
});

test('mapfile device reads remain pausable and preserve shared read-ahead through callbacks', async () => {
  const backing = createDeviceFuseFileSystem(createMemoryFuseFileSystem()), attr = await statFusePath(backing, '/dev/null');
  const started = Promise.withResolvers<void>(), response = Promise.withResolvers<Uint8Array>();
  let reads = 0, released = 0;
  const descriptor: FuseDescriptorSource = {
    identity: {}, getattr: async () => attr, access: async () => {},
    open: async () => ({ getattr: async () => attr, read: async () => { reads++; started.resolve(); return reads === 1 ? response.promise : new Uint8Array(); }, release: async () => { released++; } }),
  };
  const fs = createDeviceFuseFileSystem(backing, { keys: () => [7], get: fd => fd === 7 ? descriptor : undefined });
  const commands = new CommandRegistry(), source = 'cb(){ read ignored; }; mapfile -tc1 -Ccb a </dev/fd/7';
  const execution = new DurableExecution(source, { fs, commands });
  const running = execution.run();
  try {
    await started.promise; await execution.pause();
    const snapshot = execution.snapshot(); response.resolve(new TextEncoder().encode('one\ntwo\nthree\nfour\n'));
    for (let count = 0; count < 50; count++) await Promise.resolve();
    assert.equal(execution.snapshot(), snapshot);
    let restored = DurableExecution.restore(source, snapshot, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    for (let count = 0; count < 280 && restored.executionState !== 'finished'; count++) {
      await restored.step(); restored = DurableExecution.restore(source, restored.snapshot(), { fs, commands, files: restored.files, fileOpenings: restored.fileOpenings, predicateChecks: restored.predicateChecks, directoryChecks: restored.directoryChecks, descriptorResolutions: restored.descriptorResolutions, globStats: restored.globStats, directoryOpenings: restored.directoryOpenings });
    }
    const stopped = assert.rejects(running, /transferred/); execution.resume(); await stopped;
    assert.equal(restored.executionState, 'finished'); assert.equal(restored.result.stderr.length, 0);
    assert.deepEqual(JSON.parse(restored.snapshot()).variables.a, { kind: 'indexed', elements: [['0', 'one'], ['1', 'three']] });
    assert.equal(reads, 2); assert.equal(released, 1);
  } finally { response.resolve(new Uint8Array()); await fs.destroy(); }
});

test('mapfile snapshots reject forged record state and callback ownership', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = 'mapfile -tc1 -C: a';
  const execution = new DurableExecution(source, { fs, commands, stdin: 'one\n' });
  try {
    for (let count = 0; count < 50; count++) if ((await execution.step()).kind === 'eval-enter') break;
    const snapshot = execution.snapshot();
    const mutations = [
      (state: { frames: Record<string, unknown>[]; limits: Record<string, number> }) => { state.frames.at(-2)!.quantum = 0; },
      (state: { frames: Record<string, unknown>[]; limits: Record<string, number> }) => { state.frames.at(-2)!.origin = 4294967296; },
      (state: { frames: Record<string, unknown>[]; limits: Record<string, number> }) => { state.frames.at(-2)!.skipped = 1; },
      (state: { frames: Record<string, unknown>[]; limits: Record<string, number> }) => { state.frames.at(-2)!.written = -1; },
      (state: { frames: Record<string, unknown>[]; limits: Record<string, number> }) => { state.frames.at(-2)!.bytes = [0]; },
      (state: { frames: Record<string, unknown>[]; limits: Record<string, number> }) => { state.frames.at(-2)!.present = false; },
      (state: { frames: Record<string, unknown>[]; limits: Record<string, number> }) => { state.frames.at(-2)!.phase = 'clear'; },
      (state: { frames: Record<string, unknown>[]; limits: Record<string, number> }) => { state.frames.at(-2)!.callback = null; },
      (state: { frames: Record<string, unknown>[]; limits: Record<string, number> }) => { state.frames.at(-2)!.detached = 'yes'; },
      (state: { frames: Record<string, unknown>[]; limits: Record<string, number> }) => { state.frames.at(-2)!.bytes = [...Array(100)].map(() => 97); state.limits.maxReadBytes = 5; },
      (state: { frames: Record<string, unknown>[]; limits: Record<string, number> }) => { state.frames.at(-1)!.source = 'exit 5'; },
      (state: { frames: Record<string, unknown>[]; limits: Record<string, number> }) => { delete state.frames.at(-1)!.callback; },
      (state: { frames: Record<string, unknown>[]; limits: Record<string, number> }) => { state.frames.at(-1)!.assignments = { x: 'forged' }; },
      (state: { frames: Record<string, unknown>[]; limits: Record<string, number> }) => { state.frames.at(-1)!.command = 999; },
    ];
    for (const mutate of mutations) { const state = JSON.parse(snapshot); mutate(state); assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i); }
    await execution.run(); assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});
