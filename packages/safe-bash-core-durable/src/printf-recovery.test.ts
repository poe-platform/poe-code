import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand, printfCommands } from 'safe-bash-command-printf';
import { writeFuseFile, readFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

test('printf subscript commands and count assignments run once across every boundary', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'key', async execute(context) {
    calls++; await context.stdout.write(new TextEncoder().encode('1')); return { exitCode: 0 };
  } }]);
  const source = "printf -v 'a[$(key)]' 'a%n:%s' n b; declare -p a n";
  let execution = new DurableExecution(source, { fs, commands });
  const events: string[] = [];
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      events.push((await execution.step()).kind);
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1);
    assert.equal(Buffer.from(execution.result.stdout).toString(), 'declare -a a=([1]="a:b")\ndeclare -- n="1"\n');
    assert.ok(events.includes('before-printf-format')); assert.equal(events.filter(kind => kind === 'before-printf-assignment').length, 2);
  } finally { await fs.destroy(); }
});

test('signals cannot retarget a printf destination after its index has been selected', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = "trap 'i=7; declare -n n=b' USR1; i=0; declare -n n=a; printf -v 'n[i++]' '%s' new; declare -p a i n";
  let execution = new DurableExecution(source, { fs, commands }), sent = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!sent && event.kind === 'before-array-assignment' && event.name === 'a' && event.value === 'new') { execution.deliverSignal('USR1'); sent = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(sent, true); assert.equal(execution.executionState, 'finished');
    assert.equal(Buffer.from(execution.result.stdout).toString(), 'declare -a a=([0]="new")\ndeclare -- i="7"\ndeclare -n n="b"\n');
  } finally { await fs.destroy(); }
});

for (const modifier of ['', 'command ', 'builtin ']) test(`custom printf ownership survives ${modifier || 'ordinary'} dispatch`, async () => {
  const fs = createMemoryFuseFileSystem(), calls: string[][] = [];
  const commands = new CommandRegistry([{ name: 'printf', execute(context) { calls.push([...context.args]); return { exitCode: 19 }; } }]);
  const source = `${modifier}printf -v x '%n' y`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      assert.notEqual((await execution.step()).kind, 'before-printf-format');
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.result.exitCode, 19); assert.deepEqual(calls, [['-v', 'x', '%n', 'y']]);
  } finally { await fs.destroy(); }
});

test('function lookup precedes official printf formatting and builtin bypasses that function', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = "printf(){ x=function; }; printf -v x ignored; builtin printf -v y '%s' builtin; declare -p x y";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(Buffer.from(execution.result.stdout).toString(), 'declare -- x="function"\ndeclare -- y="builtin"\n');
  } finally { await fs.destroy(); }
});

test('plugin width limits remain fixed after restoring with a more permissive formatter', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  printfCommands({ limits: { maxWidth: 3, maxPrecision: 2 } }).setup({ commands, use() {}, registerFileSystem() {} });
  const source = "printf -v x 'a%n%4s' n b; declare -p x n";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    while ((await execution.step()).kind !== 'before-printf-format') { /* reach formatter admission */ }
    commands.register(createPrintfCommand(), { replace: true });
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(Buffer.from(execution.result.stdout).toString(), 'declare -- x="a"\ndeclare -- n="1"\n');
    assert.match(Buffer.from(execution.result.stderr).toString(), /format width or precision is too large/);
  } finally { await fs.destroy(); }
});

test('printf restore rejects missing ownership, tightened limits and malformed formatting state', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]), source = "printf -v x 'a%n' n";
  const execution = new DurableExecution(source, { fs, commands });
  try {
    while ((await execution.step()).kind !== 'before-printf-format') { /* reach formatter admission */ }
    const snapshot = execution.snapshot();
    for (const replacement of [undefined, { name: 'printf', execute() { return { exitCode: 0 }; } }, createPrintfCommand({ limits: { maxWidth: 1 } })]) {
      assert.throws(() => DurableExecution.restore(source, snapshot, { fs, commands: new CommandRegistry(replacement ? [replacement] : []) }), /incompatible printf/);
    }
    for (const mutate of [
      (frame: { cursor: Record<string, unknown>; output: unknown; limits: Record<string, unknown>; phase: string; target: unknown }) => { frame.cursor.offset = 100; },
      (frame: { cursor: Record<string, unknown>; output: unknown; limits: Record<string, unknown>; phase: string; target: unknown }) => { frame.cursor.argument = 0; },
      (frame: { cursor: Record<string, unknown>; output: unknown; limits: Record<string, unknown>; phase: string; target: unknown }) => { frame.cursor.count = 100; },
      (frame: { cursor: Record<string, unknown>; output: unknown; limits: Record<string, unknown>; phase: string; target: unknown }) => { frame.cursor.passStart = 3; },
      (frame: { cursor: Record<string, unknown>; output: unknown; limits: Record<string, unknown>; phase: string; target: unknown }) => { frame.output = [65]; },
      (frame: { cursor: Record<string, unknown>; output: unknown; limits: Record<string, unknown>; phase: string; target: unknown }) => { frame.limits.maxWidth = 2_000_000; },
      (frame: { cursor: Record<string, unknown>; output: unknown; limits: Record<string, unknown>; phase: string; target: unknown }) => { frame.phase = 'write'; },
      (frame: { cursor: Record<string, unknown>; output: unknown; limits: Record<string, unknown>; phase: string; target: unknown }) => { frame.target = { name: 'n', count: true, value: 'bad' }; },
    ]) {
      const state = JSON.parse(snapshot); mutate(state.frames.find((frame: { kind: string }) => frame.kind === 'printf'));
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
    }
    for (const startedAt of [-1, 'now']) {
      const state = JSON.parse(snapshot); state.startedAt = startedAt;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
    }
  } finally { await fs.destroy(); }
});

test('streaming printf drains through a tiny pipe without replay across snapshots', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = "printf '%s\\n' one two three | while read -r x; do printf '<%s>' \"$x\"; done";
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(Buffer.from(execution.result.stdout).toString(), '<one><two><three>');
  } finally { await fs.destroy(); }
});

test('printf redirection is truncated once and committed prefixes are not rewritten after restore', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  await writeFuseFile(fs, '/output', new TextEncoder().encode('old content'));
  const source = "printf 'first%nsecond' n > /output; declare -p n";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(Buffer.from(await readFuseFile(fs, '/output')).toString(), 'firstsecond');
    assert.equal(Buffer.from(execution.result.stdout).toString(), 'declare -- n="5"\n');
  } finally { await fs.destroy(); }
});

test('captured printf output charges the retained budget including bytes after NUL', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = "printf -v x 'a%c%s' '' long";
  let execution = new DurableExecution(source, { fs, commands, limits: { maxReadBytes: 3 } });
  try {
    await assert.rejects(async () => {
      for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
    }, /Printf assignment limit exceeded/);
  } finally { await fs.destroy(); }
});

test('printf capture cannot resume under a budget smaller than its retained bytes', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]), source = "printf -v x 'abc%n' n";
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind === 'before-printf-assignment') break;
    }
    assert.throws(() => DurableExecution.restore(source, execution.snapshot(), { fs, commands, limits: { maxReadBytes: 2 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid durable shell snapshot/);
  } finally { await fs.destroy(); }
});

test('printf shell-start timestamps remain stable across restores', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: 0 });
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]), source = "TZ=UTC printf -v x '%(%Y)T' -2; declare -p x";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); context.mock.timers.tick(365 * 86400_000);
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(Buffer.from(execution.result.stdout).toString(), 'declare -- x="1970"\n');
  } finally { await fs.destroy(); }
});

for (const expression of ['1/0', '@bad', 'missing']) test(`printf subscript failure unwinds consistently after restore: ${expression}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = `set -u; trap 'printf exit' EXIT; printf -v 'a[${expression}]' '%s' value; printf wrong`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.notEqual(execution.result.exitCode, 0);
    assert.equal(Buffer.from(execution.result.stdout).toString(), 'exit');
    assert.ok(execution.result.stderr.length > 0);
  } finally { await fs.destroy(); }
});

test('printf help describes shell assignment on stdout', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const execution = new DurableExecution('printf --help', { fs, commands });
  try {
    await execution.run();
    assert.equal(execution.result.exitCode, 2); assert.equal(execution.result.stderr.length, 0);
    assert.match(Buffer.from(execution.result.stdout).toString(), /printf \[-v var\]/);
  } finally { await fs.destroy(); }
});
