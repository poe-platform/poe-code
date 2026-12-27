import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

test('directory stacks rotate, swap and remove from either end across every checkpoint', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  for (const path of ['/one', '/two', '/three']) await mkdirFusePath(fs, path);
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([context.cwd, ...context.args]); return { exitCode: 0 }; } }]);
  const source = `pushd /one; pushd /two; pushd /three; record ~0 ~1 ~2 ~3 ~-0 ~-1 ~-2 ~-3 ~+02;
pushd +2; record ~0 ~1 ~2 ~3; pushd; record ~0 ~1 ~2 ~3;
popd -0; popd +1; popd; dirs; record "$PWD" "$OLDPWD"; dirs -c; dirs`;
  let execution = new DurableExecution(source, { fs, commands, env: { PWD: '/' } });
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [
      ['/three', '/three', '/two', '/one', '/', '/', '/one', '/two', '/three', '/one'],
      ['/one', '/one', '/', '/three', '/two'],
      ['/', '/', '/one', '/three', '/two'],
      ['/three', '/three', '/'],
    ]);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '/one /\n/two /one /\n/three /two /one /\n/one / /three /two\n/ /one /three /two\n/ /one /three\n/ /three\n/three\n/three\n/three\n');
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('directory stack no-change operations preserve relative entries, empty entries and formatting', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await mkdirFusePath(fs, '/home/child', { recursive: true });
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([context.cwd, ...context.args]); return { exitCode: 0 }; } }]);
  const source = `pushd /home; pushd /home/child; dirs -v; dirs -p -l; dirs -v -1; dirs +1 +0;
pushd -n relative; pushd -n ''; record ~1 ~-0 ~+00; pushd -n; popd -n +0;
pushd -n +1; dirs -v; dirs -c +99; dirs; record "$PWD" "$OLDPWD"`;
  let execution = new DurableExecution(source, { fs, commands, env: { HOME: '/home', PWD: '/' } });
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['/home/child', '', '/', '/home/child'], ['/home/child', '/home/child', '/home']]);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '~ /\n' +
      '~/child ~ /\n 0  ~/child\n 1  ~\n 2  /\n/home/child\n/home\n/\n 1  ~\n~/child\n' +
      '~/child relative ~ /\n~/child  relative ~ /\n~/child relative ~ /\n 0  ~/child\n 1  ~\n 2  /\n 3  ~/child\n~/child\n');
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('directory stacks are shared by functions and isolated in subshells, substitutions and concurrent stages', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/one'); await mkdirFusePath(fs, '/two');
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } }]);
  const source = `f() { pushd /one; }; f; (pushd /two; dirs -c); dirs;
x=$(pushd /two; dirs -c); dirs; { pushd /two; dirs -c; } | copy; dirs; popd`;
  let execution = new DurableExecution(source, { fs, commands, env: { PWD: '/' }, limits: { maxPipelineBytes: 3 } });
  try {
    for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), '/one /\n/two /one /\n/one /\n/one /\n/two /one /\n/one /\n/\n');
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('directory stack failures retain Bash mutation order and reject bad arguments before changes', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await mkdirFusePath(fs, '/one');
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([context.cwd, ...context.args]); return { exitCode: 0 }; } }]);
  const source = `popd; record "$?"; pushd /missing; record "$?"; pushd -n /missing;
popd; record "$?" ~1; pushd; record "$?" ~1; dirs -c;
pushd /one; dirs +9; record "$?"; popd -x; record "$?"; pushd / /one; record "$?";
dirs -c bad; record "$?" ~1; ! popd +9; record "$?"; dirs -- ignored; popd -- ignored`;
  let execution = new DurableExecution(source, { fs, commands, env: { PWD: '/' } });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['/', '1'], ['/', '1'], ['/', '1', '/missing'], ['/', '1', '/'], ['/one', '1'], ['/one', '2'], ['/one', '1'], ['/one', '2', '/'], ['/one', '0']]);
    const errors = new TextDecoder().decode(execution.result.stderr);
    assert.match(errors, /popd: directory stack empty/);
    assert.match(errors, /pushd: \/missing:/);
    assert.match(errors, /popd: \/missing:/);
    assert.match(errors, /dirs: \+9: directory stack index out of range/);
    assert.match(errors, /popd: -x: invalid number/);
  } finally { await fs.destroy(); }
});

test('directory stack option order and large indices follow recorded Bash results', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await mkdirFusePath(fs, '/one'); await mkdirFusePath(fs, '/two');
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([context.cwd, ...context.args]); return { exitCode: 0 }; } }]);
  const source = `pushd /one; pushd +1 /two /one; record "$?" ~1;
pushd +99 +0; record "$?" ~1; popd +99 +1; record "$?";
pushd +; record "$?"; dirs +9007199254740992; record "$?";
dirs -c +9007199254740992; record "$?"; dirs +9223372036854775808; record "$?";
pushd /one; pushd +1 -- /two /one; record "$?" ~1; popd -; record "$?"; popd -n ''; record "$?" ~1`;
  let execution = new DurableExecution(source, { fs, commands, env: { PWD: '/' } });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['/', '0', '/one'], ['/', '1', '/one'], ['/', '0'], ['/', '2'], ['/', '1'], ['/', '0'], ['/', '2'], ['/', '0', '/one'], ['/', '2'], ['/', '0', '~1']]);
  } finally { await fs.destroy(); }
});

test('directory operations pause before filesystem work and snapshots reject corrupted stack state', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/one');
  const commands = new CommandRegistry(), source = 'pushd /one; dirs';
  let execution = new DurableExecution(source, { fs, commands, env: { PWD: '/' } });
  try {
    let accesses = 0;
    const access = fs.access.bind(fs);
    fs.access = async (...args) => { accesses++; return access(...args); };
    let boundary = await execution.step();
    for (let count = 0; count < 10 && boundary.kind !== 'before-directory-stack'; count++) boundary = await execution.step();
    assert.equal(boundary.kind, 'before-directory-stack');
    assert.equal(accesses, 0);
    const saved = execution.snapshot();
    assert.deepEqual(JSON.parse(saved).directoryStack, []);
    assert.equal(JSON.parse(saved).cwd, '/');
    for (const stack of [null, [4], ['/one\0other']]) {
      const state = JSON.parse(saved); state.directoryStack = stack;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
    }
    for (const property of ['phase', 'name', 'args', 'assignments']) {
      const state = JSON.parse(saved); state.frames.at(-1)[property] = null;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
    }
    execution = DurableExecution.restore(source, saved, { fs, commands });
    let checked = false;
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'after-directory-check') { checked = true; break; }
    assert.ok(checked); assert.equal(accesses, 1);
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    await execution.run();
    assert.equal(accesses, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '/one /\n/one /\n');
  } finally { await fs.destroy(); }
});
