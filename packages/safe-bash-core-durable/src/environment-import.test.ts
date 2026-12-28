import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { shellValueBytes } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution, environmentEntries } from './index.js';

for (const name of ['\0null', '\0[255]', 'bad\0name', 'x=y', '=x', 'x=']) test(`reject invalid environment names at construction: ${JSON.stringify(name)}`, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'record', execute() { calls++; return { exitCode: 0 }; } }]);
  try {
    assert.throws(() => new DurableExecution('record', { fs, commands, env: { [name]: 'value' } }), /environment.*name/i);
    assert.equal(calls, 0);
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`invalid identifier environment entries remain outside shell variables: restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), rows: { name: string; value: string }[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute(context) {
    rows.push(environmentEntries(context.env).map(entry => ({ name: new TextDecoder().decode(shellValueBytes(entry.name)), value: new TextDecoder().decode(shellValueBytes(entry.value)) })));
    return { exitCode: 0 };
  } }]);
  const source = `declare -p 'a-b' 'items[0]'; unset 'a-b'; f(){ local -n a='items[0]'; declare -x a=local; record; }; f; record; exec -c record`;
  try {
    let execution = new DurableExecution(source, { fs, commands, env: { 'a-b': 'two', 'items[0]': 'three' } });
    for (let steps = 0; steps < 1000 && execution.executionState !== 'finished'; steps++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows.map(row => row.sort((a, b) => a.name.localeCompare(b.name))), [[{ name: 'a-b', value: 'two' }, { name: 'items[0]', value: 'three' }], [{ name: 'a-b', value: 'two' }, { name: 'items[0]', value: 'three' }], []]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'declare: a-b: not found\ndeclare: items[0]: not found\n');
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`forwarded raw environment names survive nested execution and restore: restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), rows: { name: number[]; value: number[] }[][] = [];
  const commands: CommandRegistry = new CommandRegistry([{ name: 'child', async execute(context) {
    const source = `declare -p $'items[\\377]' $'items[\\376]'; f(){ local -n a=$'items[\\377]'; declare -x a=changed; record; }; f; (record); record | read value; exec -c record`;
    let execution = new DurableExecution(source, { fs, commands, env: context.env });
    for (let steps = 0; steps < 1600 && execution.executionState !== 'finished'; steps++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual([...execution.result.stderr], [...new TextEncoder().encode('declare: items['), 255, ...new TextEncoder().encode(']: not found\ndeclare: items['), 254, ...new TextEncoder().encode(']: not found\n')]);
    return { exitCode: execution.result.exitCode };
  } }, { name: 'record', execute(context) {
    rows.push(environmentEntries(context.env).map(entry => ({ name: [...shellValueBytes(entry.name)], value: [...shellValueBytes(entry.value)] })));
    return { exitCode: 0 };
  } }]);
  const source = `f(){ local -n a=$'items[\\377]' b=$'items[\\376]'; declare -x a=one b=two; child; }; f`;
  try {
    const execution = new DurableExecution(source, { fs, commands }); await execution.run();
    assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stderr.length, 0);
    const expected = ['one', 'two'].map((value, index) => ({ name: [...new TextEncoder().encode('items['), 255 - index, 93], value: [...new TextEncoder().encode(value)] }));
    assert.deepEqual(rows, [expected, expected, expected, []]);
  } finally { await fs.destroy(); }
});

for (const [name, value] of [['\0null', 'x'], ['\0[65]', 'x'], ['\0[256]', 'x'], ['\0[255,0]', 'x'], ['ordinary', 'x'], ['bad\0name', 'x'], ['x=y', 'x'], ['a-b', [256]], ['a-b', [65]]] as const) test(`restore rejects malformed inherited environment: ${JSON.stringify([name, value])}`, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'record', execute() { calls++; return { exitCode: 0 }; } }]);
  try {
    const execution = new DurableExecution('record', { fs, commands, env: { 'a-b': 'original' } });
    const saved = JSON.parse(execution.snapshot()) as { inheritedEnvironment: Record<string, unknown> };
    saved.inheritedEnvironment[name] = value;
    assert.throws(() => DurableExecution.restore('record', JSON.stringify(saved), { fs, commands }), /snapshot/i);
    assert.equal(calls, 0);
  } finally { await fs.destroy(); }
});

test('imported invalid identifiers are copied at construction and retained through child snapshots', async () => {
  const fs = createMemoryFuseFileSystem(), env = { 'a-b': 'original' }, rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute(context) { rows.push(environmentEntries(context.env).map(entry => new TextDecoder().decode(shellValueBytes(entry.value)))); return { exitCode: 0 }; } }]);
  const source = '(record); { record; } & wait; record';
  try {
    let execution = new DurableExecution(source, { fs, commands, env }); env['a-b'] = 'changed';
    for (let steps = 0; steps < 500 && execution.executionState !== 'finished'; steps++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['original'], ['original'], ['original']]);
    assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`inherited function metadata stays data alongside an explicit definition: restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute(context) { rows.push(environmentEntries(context.env).filter(entry => entry.name === 'BASH_FUNC_f%%').map(entry => new TextDecoder().decode(shellValueBytes(entry.value)))); return { exitCode: 0 }; } }]);
  const source = 'f(){ : new; }; export -f f; record';
  try {
    let execution = new DurableExecution(source, { fs, commands, env: { 'BASH_FUNC_f%%': '() { : old; }' } });
    for (let steps = 0; steps < 300 && execution.executionState !== 'finished'; steps++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['() { : old; }', '() {  : new\n}']]);
    assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});
