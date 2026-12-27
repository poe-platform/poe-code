import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { getEnvironmentValue, shellValueBytes, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

test('automatic export stays isolated in concurrent pipeline stages and carries into host commands', async () => {
  const fs = createMemoryFuseFileSystem(), environments: Record<string, string>[] = [];
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { environments.push({ ...context.env }); await context.stdout.write(new TextEncoder().encode('first\nsecond\n')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { environments.push({ ...context.env }); return { exitCode: 0 }; } },
  ]);
  const source = 'root=original; { set -a; root=child; f(){ :; }; emit; } | { set -a; while read line; do record; done; }; record';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 700 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(environments, [{ root: 'child', 'BASH_FUNC_f%%': '() {  :\n}' }, { line: 'first' }, { line: 'second' }, {}]);
    const state = JSON.parse(execution.snapshot()); assert.equal(state.allexport, false); assert.deepEqual(state.exported, []); assert.equal(state.functions.some((entry: { exported: boolean }) => entry.exported), false);
  } finally { await fs.destroy(); }
});

test('signals at arithmetic and read assignment boundaries select the current automatic export mode', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "trap 'set +a' USR1; set -a; ((a=2)); set -a; read b <<<word; declare -p a b";
  let execution = new DurableExecution(source, { fs, commands }); const delivered = new Set<string>();
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if ((event.kind === 'before-arithmetic-assignment' || event.kind === 'before-read-assignment') && !delivered.has(event.kind)) {
        delivered.add(event.kind); execution.deliverSignal('USR1');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(delivered.size, 2);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -- a="2"\ndeclare -- b="word"\n');
  } finally { await fs.destroy(); }
});

test('a restored declaration operand does not export an earlier binding again after a signal', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "trap 'export -n a; set +a' USR1; set -a; declare a=one b=two; declare -p a b";
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'before-declaration' && event.argument === 'b=two') { delivered = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(delivered);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -- a="one"\ndeclare -- b="two"\n');
  } finally { await fs.destroy(); }
});

test('prepared command environments retain automatically exported bindings after handler changes', async () => {
  const fs = createMemoryFuseFileSystem(), environments: Record<string, string>[] = [];
  const commands = new CommandRegistry([{ name: 'inspect', execute: context => { environments.push({ ...context.env }); return { exitCode: 0 }; } }]);
  const source = "trap 'set +a; export -n a; a=changed; export -nf f' USR1; set -a; a=one; f(){ :; }; inspect; inspect";
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'before-invocation') { delivered = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(delivered);
    assert.deepEqual(environments, [{ a: 'one', 'BASH_FUNC_f%%': '() {  :\n}' }, {}]);
  } finally { await fs.destroy(); }
});

test('source and eval retain automatic export changes and hidden global flags across nested locals', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  await writeFuseFile(fs, '/settings', new TextEncoder().encode('set -a; declare -g a=global; eval "f(){ :; }"'));
  const source = 'a=original; outer(){ local a=outer; inner(){ local a=inner; . /settings; declare -p a; }; inner; declare -p a; }; outer; declare -p a; export -pf';
  let execution = new DurableExecution(source, { fs, commands }); let replaced = false;
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!replaced && event.kind === 'source-enter') { replaced = true; await writeFuseFile(fs, '/settings', new TextEncoder().encode('set +a; a=wrong')); }
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(replaced);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -- a="inner"\ndeclare -- a="outer"\ndeclare -x a="global"\nf () \n{ \n    :\n}\ndeclare -fx f\n');
  } finally { await fs.destroy(); }
});

test('automatic export preserves raw value bytes through a live pause and explicit pending-write recovery', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reached = Promise.withResolvers<void>();
  let calls = 0, recoveries = 0, id = '';
  const source = new Uint8Array([...new TextEncoder().encode("set -a; a='"), 255, ...new TextEncoder().encode("'; target")]);
  const commands = new CommandRegistry([{ name: 'target', execute: async context => {
    calls++; assert.deepEqual([...shellValueBytes(getEnvironmentValue(context.env, 'a')!)], [255]);
    await context.stdout.write(new Uint8Array([88])); return { exitCode: 7 };
  } }]);
  const execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'before-command-write') { id = event.invocation; reached.resolve(); return 'pause'; }
  } });
  try {
    await reached.promise; await execution.pause();
    const snapshot = execution.snapshot(); controller.abort(); await assert.rejects(running);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, recoveries: new Map([[id, async (context, pending) => {
      recoveries++; assert.deepEqual([...shellValueBytes(getEnvironmentValue(context.env, 'a')!)], [255]);
      assert.equal(pending.length, 1); await pending[0]!.result; return { exitCode: 7 };
    }]]) });
    assert.equal((await restored.run()).exitCode, 7); assert.equal(calls, 1); assert.equal(recoveries, 1);
    assert.deepEqual([...restored.result.stdout], [88]); assert.deepEqual(JSON.parse(restored.snapshot()).exported, ['a']);
  } finally { controller.abort(); await running.catch(() => {}); await fs.destroy(); }
});

test('automatic export rejects malformed root and saved scope options before command execution', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'inspect', execute: () => { calls++; return { exitCode: 0 }; } }]);
  try {
    for (const source of ['set -a; inspect', 'set -a; (inspect)', 'set -a; inspect | :', 'set -a; value=$(inspect)']) {
      const execution = new DurableExecution(source, { fs, commands }); let snapshot = '';
      for (let count = 0; count < 100; count++) {
        const event = await execution.step();
        if (source.endsWith('| :') ? Object.keys(JSON.parse(execution.snapshot()).tasks).length > 0
          : source.includes('$(inspect)') ? event.kind === 'substitution-enter'
          : source.endsWith('(inspect)') ? event.kind === 'subshell-enter' : event.kind === 'after-command') { snapshot = execution.snapshot(); break; }
      }
      assert.ok(snapshot);
      for (const value of ['true', 1, null, undefined]) {
        const state = JSON.parse(snapshot); state.allexport = value;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
      }
      const state = JSON.parse(snapshot);
      const child = Object.values(state.tasks)[0] as { allexport: unknown } | undefined;
      const frame = state.frames.find((entry: { kind: string }) => entry.kind === 'subshell' || entry.kind === 'substitution');
      if (child) child.allexport = 0;
      else if (frame) delete frame.saved.allexport;
      else state.version--;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
    }
    assert.equal(calls, 0);
  } finally { await fs.destroy(); }
});

test('pausing between set options preserves automatic export without resetting command quotas', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'set -af; a=one; b=two';
  const execution = new DurableExecution(source, { fs, commands, limits: { maxCommands: 2 } });
  try {
    for (let count = 0; count < 60; count++) {
      const event = await execution.step(); if (event.kind === 'before-shell-option' && event.name === 'noglob') break;
    }
    const snapshot = execution.snapshot(); assert.equal(JSON.parse(snapshot).allexport, true);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, limits: { maxCommands: 100 } });
    for (let count = 0; count < 60; count++) if ((await restored.step()).kind === 'after-command' && JSON.parse(restored.snapshot()).variables.a === 'one') break;
    const saved = JSON.parse(restored.snapshot()); assert.deepEqual(saved.exported, ['a']); assert.equal(saved.commands, 2); assert.equal(saved.limits.maxCommands, 2);
    await assert.rejects(restored.run(), /Command limit/);
  } finally { await fs.destroy(); }
});
