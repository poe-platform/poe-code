import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { FsError, writeFuseFile, renameFusePath, symlinkFusePath, mkdirFusePath } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

const predicates: [string, number][] = [['-e', 0], ['-p', 0], ['-f', 1], ['-d', 1], ['-L', 0], ['-h', 0], ['-r', 0], ['-w', 0], ['-x', 1], ['-s', 1], ['-u', 1], ['-g', 1], ['-k', 1], ['-O', 0], ['-G', 0], ['-N', 1]];

test('closed shell descriptor predicates never inspect backing numeric entries', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/dev/fd', { recursive: true });
  await symlinkFusePath(fs, '/dev/fd', '/alias');
  const lookup = fs.lookup.bind(fs); let numericLookups = 0, calls = 0;
  fs.lookup = async (...args) => {
    if (new TextDecoder().decode(args[1]) === '3') { numericLookups++; throw new FsError('EIO'); }
    return lookup(...args);
  };
  const commands = new CommandRegistry([{ name: 'check', execute: () => { calls++; return { exitCode: 0 }; } }]);
  try {
    const execution = new DurableExecution('[[ ! -e /dev/./fd/3 && ! -e /alias/3 ]] && check', { fs, commands });
    await execution.run(); assert.equal(execution.result.exitCode, 0); assert.equal(calls, 1); assert.equal(numericLookups, 0);
  } finally { fs.lookup = lookup; await fs.destroy(); }
});

test('closed standard aliases keep link identity through relative and symlinked directories', async () => {
  const fs = createMemoryFuseFileSystem();
  await symlinkFusePath(fs, '/dev', '/devices');
  const source = `exec 0<&-; exec 1>&-; exec 2>&-; cd /devices;
    [[ -L stdin && -h /dev/./stdout && -L /devices/stderr && ! -e stdin && ! -p /devices/stderr && ! -L /devices/fd/0 ]]`;
  const commands = new CommandRegistry();
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});
for (const mode of ['<', '>']) for (const restore of [false, true]) test('process descriptor predicates retain link, FIFO and access semantics: ' + mode + '/' + restore, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const body = predicates.map(([operator]) => `[[ ${operator} "$1" ]]; record "$?"`).join('; ');
  const source = 'check(){ ' + body + '; }; check ' + mode + '(:)';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let steps = 0; steps < 500 && execution.executionState !== 'finished'; steps++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, predicates.map(([, status]) => [String(status)]));
    assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).pipes, {});
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test('descriptor identity follows retained pipes and file inodes: ' + restore, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await writeFuseFile(fs, '/file', Uint8Array.of(97));
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'replace', execute: async () => { await renameFusePath(fs, '/file', '/retained'); await writeFuseFile(fs, '/file', new Uint8Array()); return { exitCode: 0 }; } },
  ]);
  const source = `exec {r}< <(:); exec {alias}<&"$r";
    [[ /dev/fd/$r -ef /dev/fd/$alias ]]; record "$?"; [[ /dev/fd/$r -ef <(:) ]]; record "$?";
    exec {file}</file; replace; [[ -f /dev/fd/$file && -s /dev/fd/$file && -L /dev/fd/$file ]]; record "$?";
    [[ /dev/fd/$file -ef /retained ]]; record "$?"; [[ /dev/fd/$file -ef /file ]]; record "$?";
    [[ /dev/fd/$file -ef /dev/fd/$r ]]; record "$?";
    exec {file}<&-; exec {r}<&-; exec {alias}<&-`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let steps = 0; steps < 450 && execution.executionState !== 'finished'; steps++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['0'], ['1'], ['0'], ['0'], ['1'], ['1']]);
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('regular descriptor access uses the supplied filesystem without reopening or forgetting the file', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/file', Uint8Array.of(97));
  const access = fs.access.bind(fs), open = fs.open.bind(fs), forget = fs.forget.bind(fs);
  let checking = false, accesses = 0, opens = 0, forgets = 0;
  fs.access = async (...args) => { if (checking) { accesses++; throw new FsError('EACCES'); } return access(...args); };
  fs.open = async (...args) => { if (checking) opens++; return open(...args); };
  fs.forget = async (...args) => { if (checking) forgets++; return forget(...args); };
  const source = 'exec 3</file; [[ -r /dev/fd/3 ]]';
  const commands = new CommandRegistry();
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let steps = 0; steps < 70 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step();
      if (event.kind === 'before-conditional-test') checking = true;
      if (event.kind === 'after-conditional-test') { checking = false; assert.equal(accesses, 1); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1); assert.equal(accesses, 1); assert.equal(opens, 0); assert.equal(forgets, 0);
  } finally { fs.access = access; fs.open = open; fs.forget = forget; await fs.destroy(); }
});

test('virtual stream timestamps and creator identities survive restoration', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'advance', execute: () => { t.mock.timers.setTime(2000); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `exec {one}< <(:); advance; exec {two}< <(:);
    [[ /dev/fd/$one -ot /dev/fd/$two ]]; record "$?"; [[ /dev/fd/$two -nt /dev/fd/$one ]]; record "$?";
    [[ -O /dev/fd/$one ]]; record "$?"; [[ -G /dev/fd/$one ]]; record "$?";
    exec {one}<&-; exec {two}<&-`;
  let identity = { effectiveUid: 42, effectiveGid: 17 };
  try {
    let execution = new DurableExecution(source, { fs, commands, predicateIdentity: identity });
    for (let steps = 0; steps < 300 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step();
      if (event.kind === 'before-conditional-test') identity = { effectiveUid: 99, effectiveGid: 17 };
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, predicateIdentity: identity, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['0'], ['0'], ['1'], ['0']]);
  } finally { await fs.destroy(); }
});

test('completed descriptor predicates survive restoration without rereading changed metadata', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/file', Uint8Array.of(97));
  const source = 'exec 3</file; [[ -s /dev/fd/3 ]]'; let checked = false;
  const commands = new CommandRegistry();
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let steps = 0; steps < 70 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step();
      if (event.kind === 'after-conditional-test') { checked = true; await writeFuseFile(fs, '/file', new Uint8Array()); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(checked); assert.equal(execution.result.exitCode, 0); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('descriptor metadata cancellation is fatal and closes the borrowed handle once', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/file', Uint8Array.of(97));
  const controller = new AbortController(), reason = new Error('cancel descriptor metadata');
  const getattr = fs.getattr.bind(fs), release = fs.release.bind(fs); let checking = false, releases = 0, results = 0;
  fs.getattr = async (...args) => { const attr = await getattr(...args); if (checking) controller.abort(reason); return attr; };
  fs.release = async (...args) => { releases++; return release(...args); };
  const execution = new DurableExecution('exec 3</file; [[ -f /dev/fd/3 ]]', { fs, commands: new CommandRegistry(), signal: controller.signal });
  try {
    await assert.rejects(execution.run({ onBoundary: event => { if (event.kind === 'before-conditional-test') checking = true; if (event.kind === 'after-conditional-test') results++; } }), error => error === reason);
    assert.equal(results, 0); assert.equal(releases, 1); assert.equal(execution.files.size, 0);
  } finally { fs.getattr = getattr; fs.release = release; await fs.destroy(); }
});

test('descriptor metadata snapshots reject invalid times, owners and mismatched pipe endpoints', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = ': <(:)';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let steps = 0; steps < 30; steps++) if ((await execution.step()).kind === 'process-substitution-started') break;
    const saved = execution.snapshot();
    for (const change of ['time', 'owner', 'peer', 'missing'] as const) {
      const state = JSON.parse(saved) as Snapshot, descriptor = state.descriptions['p1:r']!; assert.equal(descriptor.kind, 'pipe');
      if (change === 'time') descriptor.stat.created = -1;
      if (change === 'owner') descriptor.stat.uid = -1;
      if (change === 'peer') descriptor.stat.created++;
      if (change === 'missing') Reflect.deleteProperty(descriptor, 'stat');
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, change);
    }
    await execution.run(); assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).pipes, {});
  } finally { await fs.destroy(); }
});

for (const source of [
  'exec 0<&-; [[ -L /dev/stdin && ! -e /dev/stdin && ! -L /dev/fd/0 ]]',
  '[[ -e /dev/stdin && -p /dev/stdin && -r /dev/stdin && ! -w /dev/stdin ]]',
  'exec 3>&1; [[ /dev/stdout -ef /dev/fd/3 && /dev/stdout != /dev/fd/3 && ! /dev/stdout -ef /dev/stderr ]]',
  '[[ -p /dev/stdout && -w /dev/stdout && ! -r /dev/stdout && -L /dev/stdout ]]',
]) test('inherited stream predicates preserve aliases and link existence: ' + source, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let steps = 0; steps < 150 && execution.executionState !== 'finished'; steps++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`conditional paths traverse the descriptor namespace (restore=${restore})`, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await symlinkFusePath(fs, '/dev/fd', '/alias');
  await symlinkFusePath(fs, '/dev', '/devices');
  await symlinkFusePath(fs, '/dev/fd/3', '/input-link');
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `[[ -d /dev && -d /dev/fd && -r /dev/fd && -x /dev/fd && ! -w /dev/fd ]]; record directory "$?";
    cd /dev/fd; [[ -d . && -d ../fd ]]; record relative "$?";
    exec 3<&0; [[ -p /dev/./fd/3 && -L /dev/./fd/3 ]]; record normalized "$?";
    [[ -p /alias/3 && -L /alias/3 && /alias/3 -ef /dev/fd/0 ]]; record alias "$?";
    [[ -p /input-link && -L /input-link && /input-link -ef /dev/stdin ]]; record link "$?";
    [[ -p /devices/stdin && /devices/stdin -ef /alias/3 ]]; record standard "$?";
    [[ ! -e /alias/3/ && ! -e /alias/3/../3 ]]; record trailing "$?";
    exec 3<&-; [[ ! -e /alias/3 && ! -L /alias/3 && -L /input-link && ! -e /input-link ]]; record closed "$?"`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 700 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, ['directory', 'relative', 'normalized', 'alias', 'link', 'standard', 'trailing', 'closed'].map(label => [label, '0']));
  } finally { await fs.destroy(); }
});

test('conditional descriptor aliases retain renamed file identity and shadow closed backing numbers', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await writeFuseFile(fs, '/file', Uint8Array.of(97));
  await mkdirFusePath(fs, '/dev/fd', { recursive: true });
  await writeFuseFile(fs, '/dev/fd/3', new Uint8Array());
  await symlinkFusePath(fs, '/dev/fd', '/alias');
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'replace', execute: async () => { await renameFusePath(fs, '/file', '/retained'); await writeFuseFile(fs, '/file', new Uint8Array()); return { exitCode: 0 }; } },
  ]);
  const source = `exec 3</file; replace;
    [[ -f /alias/3 && -s /alias/3 && -L /alias/3 && -r /alias/3 ]]; record "$?";
    [[ /alias/3 -ef /retained && /retained -ef /alias/3 && /alias/3 -ef /dev/./fd/3 && ! /alias/3 -ef /file ]]; record "$?";
    exec 3<&-; [[ ! -e /dev/fd/3 && ! -e /alias/3 && ! -L /alias/3 ]]; record "$?"`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['0'], ['0'], ['0']]); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});
