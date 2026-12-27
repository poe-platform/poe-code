import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { shellValueBytes } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution, environmentEntries } from './index.js';

const bytes = (text: string): number[] => [...new TextEncoder().encode(text)];
const name = [120, 255], second = [120, 254];

for (const restore of [false, true]) test(`raw function names in concurrent pipes, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => {
    calls++;
    for await (const chunk of context.stdin) await context.stdout.write(chunk);
    return { exitCode: 0 };
  } }]);
  const source = Uint8Array.from([...name, ...bytes('(){ declare -F; }; '), ...name,
    ...bytes(' | copy; { '), ...name, ...bytes(' | copy; } & wait; '), ...name]);
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 1000; count++) {
      const event = await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 2);
    assert.deepEqual([...execution.result.stdout], Array.from({ length: 3 }, () => [...bytes('declare -f '), ...name, 10]).flat());
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('raw exported names survive pending invocation recovery without executing the host command again', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reached = Promise.withResolvers<void>();
  let calls = 0, recoveries = 0, id = '';
  const source = Uint8Array.from([...name, ...bytes("(){ :; }; export -f '"), ...name, ...bytes("'; token='"), 254, ...bytes("'; export token; target")]);
  const expected = [
    { name: bytes('token'), value: [254] },
    { name: [...bytes('BASH_FUNC_'), ...name, ...bytes('%%')], value: bytes('() {  :\n}') },
  ];
  const commands = new CommandRegistry([{ name: 'target', execute: async context => {
    calls++;
    assert.deepEqual(environmentEntries(context.env).map(entry => ({ name: [...shellValueBytes(entry.name)], value: [...shellValueBytes(entry.value)] })), expected);
    // Names outside UTF-8 never become lossy or colliding text bindings.
    assert.deepEqual(Object.keys(context.env), ['token']);
    await context.stdout.write(Uint8Array.of(88)); return { exitCode: 7 };
  } }]);
  const execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'before-command-write') { id = event.invocation; reached.resolve(); return 'pause'; }
  } });
  try {
    await reached.promise; await execution.pause();
    const snapshot = execution.snapshot(); controller.abort(); await assert.rejects(running);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, recoveries: new Map([[id, async (context, pending) => {
      recoveries++;
      assert.deepEqual(environmentEntries(context.env).map(entry => ({ name: [...shellValueBytes(entry.name)], value: [...shellValueBytes(entry.value)] })), expected);
      await pending[0]!.result; return { exitCode: 7 };
    }]]) });
    assert.equal((await restored.run()).exitCode, 7); assert.equal(calls, 1); assert.equal(recoveries, 1);
    assert.deepEqual([...restored.result.stdout], [88]);
  } finally { controller.abort(); await running.catch(() => {}); await fs.destroy(); }
});

test('raw name listing order and signal removals resume without repeating completed rows', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = Uint8Array.from([...name, ...bytes('(){ :; }; '), ...second, ...bytes("(){ :; }; export -f '"), ...name,
    ...bytes("' '"), ...second, ...bytes("'; trap 'unset -f \""), ...name, ...bytes('"\' USR1; export -pf')]);
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 300; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'before-declaration-list' && JSON.stringify(event.argument) === JSON.stringify(name)) {
        delivered = true; execution.deliverSignal('USR1');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.ok(delivered); assert.equal(execution.executionState, 'finished');
    assert.deepEqual([...execution.result.stdout], [...second, ...bytes(' () \n{ \n    :\n}\ndeclare -fx '), ...second, 10]);
  } finally { await fs.destroy(); }
});

test('function records and prepared environments reject forged names, bodies, attributes and invalid environment bytes', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([{ name: 'target', execute: () => { assert.fail('invalid snapshot ran a command'); } }]);
  const source = Uint8Array.from([...name, ...bytes("(){ :; }; export -f '"), ...name, ...bytes("'; target")]);
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-invocation') break;
    const snapshot = execution.snapshot();
    for (const mutation of ['name', 'canonical', 'body', 'attribute', 'duplicate', 'env-name', 'env-value', 'env-nul', 'version']) {
      const state = JSON.parse(snapshot), frame = state.frames.at(-1);
      if (mutation === 'name') state.functions[0].name = [120, 254];
      if (mutation === 'canonical') state.functions[0].name = [120];
      if (mutation === 'body') state.functions[0].body = 0;
      if (mutation === 'attribute') state.functions[0].readonly = 1;
      if (mutation === 'duplicate') state.functions.push({ ...state.functions[0] });
      if (mutation === 'env-name') frame.invocation.context.env[0].name = [300];
      if (mutation === 'env-value') frame.invocation.context.env[0].value = [65];
      if (mutation === 'env-nul') frame.invocation.context.env[0].name = '\0';
      if (mutation === 'version') state.version--;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
  } finally { await fs.destroy(); }
});

for (const source of ['foo$(){ :; }', '$(){ :; }', 'x=y(){ :; }']) test(`reject malformed definition: ${source}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  try { assert.throws(() => new DurableExecution(source, { fs, commands }), SyntaxError); }
  finally { await fs.destroy(); }
});

test('function lookup work remains bounded after restoring a large inventory', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = Array.from({ length: 30 }, (_, index) => `function-${index}-${'x'.repeat(1000)}(){ :; }; `).join('') + ':; reached=yes';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200; count++) {
      const event = await execution.step();
      if (event.kind === 'before-command' && event.offset === source.lastIndexOf(':;')) break;
    }
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, limits: { maxPatternSteps: state.patternSteps + 1000 } });
    await assert.rejects(restored.run(), /work limit/i); assert.equal(JSON.parse(execution.snapshot()).variables.reached, undefined);
  } finally { await fs.destroy(); }
});

test('declaration and automatic exports preserve slashes, equals signs and duplicate environment names', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: { name: string; value: string }[][] = [];
  const commands = new CommandRegistry([{ name: 'inspect', execute: context => {
    rows.push(environmentEntries(context.env).map(entry => ({ name: new TextDecoder().decode(shellValueBytes(entry.name)), value: new TextDecoder().decode(shellValueBytes(entry.value)) })));
    return { exitCode: 0 };
  } }]);
  const source = 'function x/y { :; }; declare -fx x/y; set -a; function x=y { :; }; function x=z { :; }; inspect';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [[
      { name: 'BASH_FUNC_x/y%%', value: '() {  :\n}' },
      { name: 'BASH_FUNC_x', value: 'y%%=() {  :\n}' },
      { name: 'BASH_FUNC_x', value: 'z%%=() {  :\n}' },
    ]]);
  } finally { await fs.destroy(); }
});
