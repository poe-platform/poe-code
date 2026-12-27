import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('identical dynamic text retains distinct source and reference ASTs across restore', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "declare -A a; ref=\"a[\\$'key']\"; eval \"$ref=\"; read \"$ref\" <<< value";
  let execution = new DurableExecution(source, { fs, commands });
  let contexts = false, rejected = false;
  try {
    for (let count = 0; count < 180 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
      const entries = state.sources.filter((entry: { source: string }) => entry.source === "a[$'key']=");
      if (entries.length === 2) {
        contexts = true;
        assert.deepEqual(entries.map((entry: { reference?: true }) => entry.reference === true), [false, true]);
        assert.notEqual(entries[0].script, entries[1].script);
        for (const mode of [false, null, 'reference', 1, undefined]) {
          const forged = JSON.parse(snapshot), entry = forged.sources.find((entry: { reference?: true }) => entry.reference);
          entry.reference = mode;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands }), /snapshot/i);
        }
      }
      const target = state.frames.find((frame: { kind: string }) => frame.kind === 'read-target');
      if (target) {
        rejected = true;
        const forged = JSON.parse(snapshot);
        forged.frames.find((frame: { kind: string }) => frame.kind === 'read-target').reference = entries[0].script;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands }), /snapshot/i);
      }
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(contexts && rejected, true);
    assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(new Map(JSON.parse(execution.snapshot()).variables.a.elements), new Map([['key', ''], ['$key', 'value']]));
  } finally { await fs.destroy(); }
});

test('reference context propagates through nested parameters and arithmetic but stops at commands', async () => {
  const fs = createMemoryFuseFileSystem(); let effects = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: async context => {
    effects++; await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 };
  } }]);
  const source = "declare -A a=([key]=11 ['\\$key']=wrong ['$key']=22) b; read 'b[${a[$'\\''key'\\'']}]' <<< parameter; read 'b[$((a[$'\\''key'\\'']))]' <<< arithmetic; read 'b[$(effect $'\\''key'\\'')]' <<< command";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(effects, 1);
    assert.deepEqual(new Map(JSON.parse(execution.snapshot()).variables.b.elements), new Map([['22', 'arithmetic'], ['key', 'command']]));
  } finally { await fs.destroy(); }
});

test('named descriptor targets retain source quoting beside expanded reference targets', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "declare -A a; ref=\"a[\\$'key']\"; read \"$ref\" <<< value; : {a[$'key']}>/file; : {a[$'key']}>&-";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 180 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    const elements = new Map(JSON.parse(execution.snapshot()).variables.a.elements);
    assert.equal(elements.get('$key'), 'value'); assert.ok(Number(elements.get('key')) >= 10);
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('expanded references and direct arithmetic preserve raw byte keys without ANSI-C re-encoding', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const text = "declare -A a; read \"a[\\$'X']\" <<< 4; k=\"\\$X\"; ((a[$k]++)); ref=\"a[\\$'X']\"; selected=${!ref}; unset \"$ref\"";
  const source = Uint8Array.from(new TextEncoder().encode(text).map(byte => byte === 88 ? 255 : byte));
  let execution = new DurableExecution(source, { fs, commands });
  let raw = false;
  try {
    for (let count = 0; count < 240 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      const state = JSON.parse(execution.snapshot());
      raw ||= state.sources.some((entry: { source: unknown; reference?: true }) => entry.reference && Array.isArray(entry.source) && entry.source.includes(255));
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(raw, true);
    const state = JSON.parse(execution.snapshot());
    assert.equal(state.variables.selected, '5'); assert.deepEqual(state.variables.a.elements, []);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

for (const point of ['substitution-enter', 'parameter-reference']) test('reference quoting retains both lookup passes across signal at ' + point, async () => {
  const fs = createMemoryFuseFileSystem(); let effects = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: async context => {
    effects++; await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 };
  } }]);
  const source = "declare -A a; a['$key']=old; ref=\"a[\\$'key'\\$(effect $'')]\"; trap \"a['\\$key']=changed\" USR1; selected=${!ref^^}";
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signalled && (point === 'substitution-enter' ? event.kind === 'substitution-enter' : event.kind === 'parameter-reference' && event.name === 'a')) { execution.deliverSignal('USR1'); signalled = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(signalled, true);
    assert.equal(effects, 2); assert.equal(JSON.parse(execution.snapshot()).variables.selected, 'CHANGED');
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});
