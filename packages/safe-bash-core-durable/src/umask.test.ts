import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, statFusePath } from '@poe-code/safe-fs/core';
import { openFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

const cases = [
  { source: 'umask 1>&-', output: '', status: 1, error: 'write error' },
  { source: 'umask -S 077 1>&-; umask', output: '0077\n', status: 0, error: 'write error' },
  { source: "umask ''", output: '', status: 1, error: 'invalid symbolic mode' },
  { source: 'umask u+r-w', output: '', status: 1, error: 'invalid symbolic mode' },
  { source: 'umask u=rw,', output: '', status: 1, error: 'invalid symbolic mode' },
  { source: 'umask ,u=rw', output: '', status: 1, error: 'invalid symbolic mode' },
  { source: 'umask u++r', output: '', status: 1, error: 'invalid symbolic mode' },
  { source: 'umask a=; umask', output: '0777\n', status: 0 },
  { source: 'umask', output: '0022\n', status: 0 },
  { source: 'umask -S', output: 'u=rwx,g=rx,o=rx\n', status: 0 },
  { source: 'umask -pS', output: 'umask -S u=rwx,g=rx,o=rx\n', status: 0 },
  { source: 'umask 077; umask -p', output: 'umask 0077\n', status: 0 },
  { source: 'umask -pS 077', output: 'u=rwx,g=,o=\n', status: 0 },
  { source: 'umask 1777; umask', output: '0777\n', status: 0 },
  { source: 'umask 7777; umask', output: '0777\n', status: 0 },
  { source: 'umask 10000', output: '', status: 1, error: 'octal number out of range' },
  { source: 'umask 999', output: '', status: 1, error: 'octal number out of range' },
  { source: 'umask -1', output: '', status: 2, error: 'invalid option' },
  { source: 'umask -- -w; umask', output: '0222\n', status: 0 },
  { source: 'umask u=; umask', output: '0722\n', status: 0 },
  { source: 'umask u=rw,g=r,o=; umask', output: '0137\n', status: 0 },
  { source: 'umask u=rw,g=u,o=g', output: '', status: 1, error: 'invalid symbolic mode' },
  { source: 'umask a-x,a+X', output: '', status: 1, error: 'invalid symbolic mode' },
  { source: 'umask u+s,o+t', output: '', status: 1, error: 'invalid symbolic mode' },
  { source: 'umask 077 extra; umask', output: '0077\n', status: 0 },
  { source: 'umask 077; ( umask 002; umask; ); umask', output: '0002\n0077\n', status: 0 },
  { source: 'umask 077; value=$(umask 002; umask); umask', output: '0077\n', status: 0 },
  { source: 'umask 077; umask 002 | umask; umask', output: '0077\n0077\n', status: 0 },
];
for (const entry of cases) test('umask parsing and shell scope survive every boundary: ' + entry.source, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(entry.source, { fs, commands });
  try {
    for (let count = 0; count < 220 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(entry.source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, entry.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), entry.output);
    const error = new TextDecoder().decode(execution.result.stderr);
    if (entry.error) assert.ok(error.includes(entry.error), error); else assert.equal(error, '');
  } finally { await fs.destroy(); }
});

test('umask applies to redirection creation and registry command filesystem creation', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'create', execute: async context => {
    await writeFuseFile(context.fs, context.args[0]!, new Uint8Array()); return { exitCode: 0 };
  } }]);
  const source = ': >/default; umask 077; : >/private; create /command; ( umask 002; : >/child; ); : >/parent; umask 000; : >/private';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.stderr.length, 0);
    for (const [path, expected] of [['/default', 0o644], ['/private', 0o600], ['/command', 0o600], ['/child', 0o664], ['/parent', 0o600]] as const) {
      assert.equal((await statFusePath(fs, path)).mode! & 0o777, expected, path);
    }
  } finally { await fs.destroy(); }
});

test('a prepared invocation keeps its creation mask while a signal changes the shell mask', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'create', execute: async context => {
    await writeFuseFile(context.fs, '/command', new Uint8Array()); return { exitCode: 0 };
  } }]);
  const source = "trap 'umask 002' USR1; umask 077; create; umask";
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'before-invocation') { signalled = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true); assert.equal(execution.result.stderr.length, 0);
    assert.equal((await statFusePath(fs, '/command')).mode! & 0o777, 0o600);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '0002\n');
  } finally { await fs.destroy(); }
});

test('umask snapshots validate shell and pending invocation masks', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([{ name: 'create', execute: () => ({ exitCode: 0 }) }]);
  const source = 'umask 077; create', execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 50; count++) if ((await execution.step()).kind === 'before-invocation') break;
    const snapshot = execution.snapshot();
    for (const target of ['shell', 'invocation']) for (const value of [-1, 0o1000, 1.5, '077', null]) {
      const state = JSON.parse(snapshot);
      if (target === 'shell') state.umask = value; else state.frames.at(-1).invocation.context.umask = value;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
    }
    await execution.run(); assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});

test('command filesystem cleanup releases borrowed handles without destroying the host filesystem', async () => {
  const fs = createMemoryFuseFileSystem();
  let destroyed = 0, released = 0;
  const destroy = fs.destroy.bind(fs), release = fs.release.bind(fs);
  fs.destroy = async () => { destroyed++; await destroy(); };
  fs.release = async (...args) => { released++; await release(...args); };
  const commands = new CommandRegistry([{ name: 'retain', execute: async context => {
    await openFuseFile(context.fs, '/created', { flag: 'w' }); return { exitCode: 0 };
  } }]);
  const execution = new DurableExecution('umask 077; retain', { fs, commands });
  try {
    await execution.run(); assert.equal(execution.result.exitCode, 0);
    assert.equal(released, 1); assert.equal(destroyed, 0); assert.equal((await statFusePath(fs, '/created')).mode! & 0o777, 0o600);
  } finally { await fs.destroy(); }
});

for (const cancellation of ['abort', 'KILL'] as const) test('cancelled commands release scoped filesystem handles even when the handler does not settle: ' + cancellation, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const opened = Promise.withResolvers<void>();
  let released = 0; const release = fs.release.bind(fs);
  fs.release = async (...args) => { released++; await release(...args); };
  const commands = new CommandRegistry([{ name: 'retain', execute: async context => {
    await openFuseFile(context.fs, '/created', { flag: 'w' }); opened.resolve();
    await new Promise<void>(() => {}); return { exitCode: 0 };
  } }]);
  const execution = new DurableExecution('umask 077; retain', { fs, commands, signal: controller.signal });
  const running = execution.run(), reason = new Error('stop handler');
  const result = cancellation === 'abort' ? assert.rejects(running, error => error === reason) : running;
  try {
    await opened.promise;
    if (cancellation === 'abort') controller.abort(reason); else execution.deliverSignal('KILL');
    await result;
    assert.equal(released, 1);
    if (cancellation === 'KILL') assert.equal(execution.result.exitCode, 137);
  } finally { controller.abort(reason); await fs.destroy(); }
});

test('command failure retains filesystem cleanup failures alongside the original error', async () => {
  const fs = createMemoryFuseFileSystem(), primary = new Error('handler failure'), cleanup = new Error('release failure');
  let released = 0; const release = fs.release.bind(fs);
  fs.release = async (...args) => { released++; await release(...args); throw cleanup; };
  const commands = new CommandRegistry([{ name: 'retain', execute: async context => {
    await openFuseFile(context.fs, '/created', { flag: 'w' }); throw primary;
  } }]);
  const execution = new DurableExecution('retain', { fs, commands });
  try {
    await assert.rejects(execution.run(), error => {
      const failures = [error];
      for (const failure of failures) if (failure instanceof AggregateError) failures.push(...failure.errors);
      return failures.includes(primary) && failures.includes(cleanup);
    });
    assert.equal(released, 1); assert.equal(execution.executionState, 'failed');
  } finally { await fs.destroy(); }
});
