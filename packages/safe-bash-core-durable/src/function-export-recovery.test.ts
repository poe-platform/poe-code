import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { getEnvironmentValue, shellValueBytes } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

test('child function export flags remain isolated without restoring between mutations', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'f(){ :; }; (export -f f); result=$(export -f f); (g(){ :; }; export -f g); export -pf';
  try {
    const execution = new DurableExecution(source, { fs, commands });
    const result = await execution.run();
    assert.equal(result.exitCode, 0);
    assert.deepEqual([...result.stdout], []);
    assert.deepEqual(JSON.parse(execution.snapshot()).functions.filter((entry: { exported: boolean }) => entry.exported).map((entry: { name: string }) => entry.name), []);
    assert.doesNotThrow(() => DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }));
  } finally { await fs.destroy(); }
});

test('prepared invocations retain exported function bodies after a signal redefines and unexports them', async () => {
  const fs = createMemoryFuseFileSystem(), bodies: string[] = [];
  const commands = new CommandRegistry([{ name: 'inspect', execute: context => { bodies.push(context.env['BASH_FUNC_f%%']!); return { exitCode: 0 }; } }]);
  const source = "f(){ : old; }; trap 'f(){ : new; }; export -nf f' USR1; export -f f; inspect; export -f f; inspect";
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'before-invocation') { delivered = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(delivered);
    assert.deepEqual(bodies, ['() {  : old\n}', '() {  : new\n}']);
  } finally { await fs.destroy(); }
});

test('function export resumes at the next operand without replaying a flag changed by a handler', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "f(){ :; }; g(){ :; }; trap 'export -nf f' USR1; export -f f g";
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'before-declaration' && event.argument === 'g') { delivered = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(delivered);
    assert.deepEqual(JSON.parse(execution.snapshot()).functions.filter((entry: { exported: boolean }) => entry.exported).map((entry: { name: string }) => entry.name), ['g']);
  } finally { await fs.destroy(); }
});

test('function export listing observes later removals without repeating completed output', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "f(){ :; }; g(){ :; }; export -f f g; trap 'unset -f g' USR1; export -pf";
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'before-declaration-list' && event.argument === 'g') { delivered = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(delivered); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'f () \n{ \n    :\n}\ndeclare -fx f\n');
  } finally { await fs.destroy(); }
});

test('exported functions stay isolated across streaming pipeline stages', async () => {
  const fs = createMemoryFuseFileSystem(), bodies: (string | undefined)[] = [];
  const commands = new CommandRegistry([
    { name: 'inspect', execute: context => { bodies.push(context.env['BASH_FUNC_f%%']); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = 'f(){ :; }; export -f f; { export -nf f; inspect; } | copy; inspect; export -pf | copy';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 700 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(bodies, [undefined, '() {  :\n}']);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'f () \n{ \n    :\n}\ndeclare -fx f\n');
  } finally { await fs.destroy(); }
});

test('a live pause and explicit pending-write recovery preserve exported function bytes', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reached = Promise.withResolvers<void>();
  let launches = 0, recoveries = 0, id = '';
  const source = new Uint8Array([...new TextEncoder().encode("f(){ : '"), 255, ...new TextEncoder().encode("'; }; export -f f; target")]);
  const expected = [...new TextEncoder().encode("() {  : '"), 255, ...new TextEncoder().encode("'\n}")];
  const commands = new CommandRegistry([{ name: 'target', execute: async context => {
    launches++; assert.deepEqual([...shellValueBytes(getEnvironmentValue(context.env, 'BASH_FUNC_f%%')!)], expected);
    await context.stdout.write(new Uint8Array([88])); return { exitCode: 7 };
  } }]);
  const execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'before-command-write') { id = event.invocation; reached.resolve(); return 'pause'; }
  } });
  try {
    await reached.promise; await execution.pause();
    const restored = DurableExecution.restore(source, execution.snapshot(), { fs, commands, recoveries: new Map([[id, async (context, pending) => {
      recoveries++; assert.deepEqual([...shellValueBytes(getEnvironmentValue(context.env, 'BASH_FUNC_f%%')!)], expected);
      assert.equal(pending.length, 1); await pending[0]!.result; return { exitCode: 7 };
    }]]), fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    controller.abort(new Error('old host stopped')); await assert.rejects(running, /old host stopped/);
    assert.equal((await restored.run()).exitCode, 7); assert.equal(launches, 1); assert.equal(recoveries, 1);
    assert.deepEqual([...restored.result.stdout], [88]);
  } finally { controller.abort(); await running.catch(() => {}); await fs.destroy(); }
});

test('exported functions defined by eval remain source-bound and are omitted by exec -c', async () => {
  const fs = createMemoryFuseFileSystem(), environments: Record<string, string>[] = [];
  const commands = new CommandRegistry([{ name: 'inspect', execute: context => { environments.push({ ...context.env }); return { exitCode: 0 }; } }]);
  const source = "eval 'f(){ :; }'; export -f f; inspect; exec -c inspect";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(environments, [{ 'BASH_FUNC_f%%': '() {  :\n}' }, {}]);
  } finally { await fs.destroy(); }
});

test('serializing an exported function consumes retained work before any host launch', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'target', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = "f(){ : 'a long literal body'; }; export -f f; target";
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && event.args[0] === 'target') break;
    }
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, limits: { maxPatternSteps: state.patternSteps + 1 } });
    await assert.rejects(restored.step(), /Pattern work limit/); assert.equal(calls, 0);
  } finally { await fs.destroy(); }
});

test('function export snapshots reject duplicate or unknown owners and altered operand modes', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'f(){ :; }; export -f f';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-declaration') break;
    const snapshot = execution.snapshot();
    for (const mutation of ['duplicate', 'missing', 'type', 'functions', 'remove', 'index', 'phase']) {
      const state = JSON.parse(snapshot), frame = state.frames.at(-1);
      if (mutation === 'duplicate') state.functions.push({ ...state.functions[0] });
      if (mutation === 'missing') state.functions[0].name = 'missing';
      if (mutation === 'type') state.functions[0].exported = {};
      if (mutation === 'functions') frame.functions = false;
      if (mutation === 'remove') frame.remove = true;
      if (mutation === 'index') frame.index = frame.args.length;
      if (mutation === 'phase') frame.phase = 'listing';
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
  } finally { await fs.destroy(); }
});

test('exported body text remains executable after explicit transfer without importing host environment functions', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = []; let transported = '';
  const commands = new CommandRegistry([
    { name: 'transport', execute: context => { transported = context.env['BASH_FUNC_f%%']!; return { exitCode: 0 }; } },
    { name: 'capture', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = "f(){ while IFS= read -r line; do capture \"$line\"; done <<'DOC'\nraw $x\nDOC\n}; export -f f; transport";
  try {
    const execution = new DurableExecution(source, { fs, commands });
    assert.equal((await execution.run()).exitCode, 0); assert.deepEqual(rows, []);
    const body = 'f' + transported + '\nf';
    let transferred = new DurableExecution(body, { fs, commands });
    for (let count = 0; count < 300 && transferred.executionState !== 'finished'; count++) {
      await transferred.step(); transferred = DurableExecution.restore(body, transferred.snapshot(), { fs, commands, invocations: transferred.invocations, fileOpenings: transferred.fileOpenings, predicateChecks: transferred.predicateChecks, directoryChecks: transferred.directoryChecks, descriptorResolutions: transferred.descriptorResolutions, globStats: transferred.globStats, directoryOpenings: transferred.directoryOpenings });
    }
    assert.equal(transferred.executionState, 'finished'); assert.deepEqual(rows, [['raw $x']]);
    const untrusted = new DurableExecution('f', { fs, commands, env: { 'BASH_FUNC_f%%': transported } });
    assert.equal((await untrusted.run()).exitCode, 127); assert.deepEqual(rows, [['raw $x']]);
  } finally { await fs.destroy(); }
});

test('function export output terminates through SIGPIPE when a downstream command closes early', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'set -o pipefail; f(){ :; }; export -f f; export -pf | read -n 1 byte';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 141);
  } finally { await fs.destroy(); }
});
