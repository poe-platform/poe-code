import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('capture publication survives a signal match and a restore at every event', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let calls = 0, signaled = false, publications = 0;
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { calls++; await context.stdout.write(new TextEncoder().encode('b')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `trap '[[ trap =~ (r) ]]; record trap "\${BASH_REMATCH[@]}"; pattern=changed' USR1;
    pattern='(b)'; [[ a$(emit) =~ $pattern ]]; record done "\${BASH_REMATCH[@]}"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-regex-captures') {
        publications++;
        if (!signaled) { signaled = true; execution.deliverSignal('USR1'); }
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1); assert.equal(publications, 2);
    assert.deepEqual(rows, [['trap', 'r', 'r'], ['done', 'b', 'b']]);
  } finally { await fs.destroy(); }
});

test('capture events own their raw bytes independently of the saved publication', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "subject=$'\\xff'; pattern=$'(\\xff)'; [[ $subject =~ $pattern ]]";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (;;) {
      const event = await execution.step();
      if (event.kind !== 'before-regex-captures') continue;
      assert.deepEqual(event.captures, [[255], [255]]);
      (event.captures[0] as number[])[0] = 97;
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      await execution.step();
      const saved = JSON.parse(execution.snapshot()) as Snapshot;
      assert.deepEqual(saved.variables.BASH_REMATCH, { kind: 'indexed', elements: [['0', [255]], ['1', [255]]] });
      break;
    }
  } finally { await fs.destroy(); }
});

test('restore rejects inconsistent pending regex captures and quote fragments', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = '[[ abc =~ (b) ]]';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    while ((await execution.step()).kind !== 'before-regex-captures') { /* Match, then pause before publication. */ }
    const valid = execution.snapshot();
    for (const mutate of [
      (frame: Extract<Snapshot['frames'][number], { kind: 'conditional' }>) => { delete frame.captures; },
      (frame: Extract<Snapshot['frames'][number], { kind: 'conditional' }>) => { delete frame.regex; },
      (frame: Extract<Snapshot['frames'][number], { kind: 'conditional' }>) => { frame.status = 1; },
      (frame: Extract<Snapshot['frames'][number], { kind: 'conditional' }>) => { frame.captures = []; },
      (frame: Extract<Snapshot['frames'][number], { kind: 'conditional' }>) => { frame.regex![0]!.value = 'changed'; },
    ]) {
      const state = JSON.parse(valid) as Snapshot, frame = state.frames.find(frame => frame.kind === 'conditional')!;
      assert.equal(frame.kind, 'conditional'); if (frame.kind !== 'conditional') continue;
      mutate(frame); assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
    }
  } finally { await fs.destroy(); }
});

test('regex parameter entry preserves the parent’s quote provenance', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = '[[ ab =~ "a"${unset:-b} ]]';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    while ((await execution.step()).kind !== 'parameter-enter') { /* Retain the quoted prefix in both frames. */ }
    const state = JSON.parse(execution.snapshot()) as Snapshot;
    const frame = state.frames.at(-1)!; assert.equal(frame.kind, 'parameter');
    if (frame.kind !== 'parameter') return;
    frame.regex![0]!.quoted = false;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
  } finally { await fs.destroy(); }
});

test('regex work remains charged when resuming into a second match', async () => {
  const fs = createMemoryFuseFileSystem(); let effects = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = '[[ abc =~ (b) ]]; [[ def =~ (e) ]]; effect';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    while ((await execution.step()).kind !== 'after-conditional-test') { /* The first match consumed work. */ }
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot) as Snapshot;
    assert.ok(state.patternSteps > 0);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, limits: { maxPatternSteps: state.patternSteps } });
    await assert.rejects(async () => { for (let count = 0; count < 20; count++) await restored.step(); }, /work limit/);
    assert.equal(effects, 0);
  } finally { await fs.destroy(); }
});

test('pipeline task capture publication retains stage isolation through every checkpoint', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `[[ original =~ (r) ]];
    { [[ abc =~ (b) ]]; record left "\${BASH_REMATCH[@]}"; } |
    { [[ def =~ (e) ]]; record right "\${BASH_REMATCH[@]}"; };
    record parent "\${BASH_REMATCH[@]}"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows.slice(0, 2).sort(), [['left', 'b', 'b'], ['right', 'e', 'e']]);
    assert.deepEqual(rows.slice(2), [['parent', 'r', 'r']]);
  } finally { await fs.destroy(); }
});

test('function display and eval preserve regex quote provenance and nested effects', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let calls = 0;
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { calls++; await context.stdout.write(new TextEncoder().encode('b')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'f() { [[ a.b =~ (a"."$(emit)|c) ]]; record "$?" "${BASH_REMATCH[@]}"; }; saved=$(declare -f f); unset -f f; eval "$saved"; f';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 700 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1);
    assert.deepEqual(rows, [['0', 'a.b', 'a.b']]);
  } finally { await fs.destroy(); }
});
