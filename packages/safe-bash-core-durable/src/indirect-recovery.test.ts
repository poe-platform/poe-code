import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('indirect lookup retains its target and completed index through signals', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "a=(old next); other=(wrong); i=0; ref='a[i++]'; trap 'ref=other; a[0]=changed; i=9' USR1; selected=${!ref}";
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let count = 0; count < 220 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'parameter-reference' && event.name === 'a' && event.target === '0') { execution.deliverSignal('USR1'); signalled = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true);
    const state = JSON.parse(execution.snapshot()); assert.equal(state.variables.selected, 'changed'); assert.equal(state.variables.i, '9');
  } finally { await fs.destroy(); }
});

test('an array type change cannot discard an admitted arithmetic index write', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "a=(indexed); i=0; ref='a[i++]'; trap 'unset a; declare -A a=([0]=selected [i++]=wrong)' USR1; selected=${!ref}";
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'before-arithmetic-assignment' && event.name === 'i') { execution.deliverSignal('USR1'); signalled = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true);
    const state = JSON.parse(execution.snapshot()); assert.equal(state.variables.selected, 'selected'); assert.equal(state.variables.i, '1');
  } finally { await fs.destroy(); }
});

test('indirect transformations run their two subscript substitutions once each across checkpoints', async () => {
  const fs = createMemoryFuseFileSystem(); let effects = 0;
  const commands = new CommandRegistry([{ name: 'index', execute: async context => {
    await context.stdout.write(new TextEncoder().encode(String(effects++))); return { exitCode: 0 };
  } }]);
  const source = "a=(zero one); ref='a[$(index)]'; selected=${!ref^^}";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 220 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(effects, 2);
    assert.equal(JSON.parse(execution.snapshot()).variables.selected, 'ONE');
  } finally { await fs.destroy(); }
});

test('malformed indirect targets cannot run embedded commands before rejecting', async () => {
  const fs = createMemoryFuseFileSystem(); let effects = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } }]);
  try {
    for (const target of ['a[$(effect)]tail[1]', 'a[$(effect)]=bad[1]', 'a[$(effect)]>file[1]', 'a[$(effect)]; effect', 'a[$(effect)]&effect', 'a[$(effect)]= #ignored[1]', 'a[$(effect)]=; #ignored[1]', '! a[$(effect)]', ' a[$(effect)]']) {
      const source = `ref='${target}'; selected=\${!ref}`;
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 80 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1); assert.equal(effects, 0);
    }
  } finally { await fs.destroy(); }
});

test('indirect subscript work cannot reset its arithmetic quota on restore', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "a=(one two); i=0; ref='a[i++]'; selected=${!ref^^}";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let found = false;
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind === 'parameter-reference' && event.name === 'a') { found = true; break; }
    }
    assert.equal(found, true);
    const used = JSON.parse(execution.snapshot()).arithmeticSteps;
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, limits: { maxArithmeticSteps: used }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    const resumed = DurableExecution.restore(source, execution.snapshot(), { fs, commands, limits: { maxArithmeticSteps: used + 1000 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    await assert.rejects(resumed.run(), /arithmetic.*limit/i);
  } finally { await fs.destroy(); }
});

for (const operator of ['', ':-fallback', '#?', '^^', '@Q', ':1', '//x/X']) {
  test(`indirect associative byte keys survive every ${operator || 'plain'} boundary`, async () => {
    const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
    const source = `declare -A a; a[$'\\xff']=$'x\\xfe'; ref=$'a[\\xff]'; selected=\${!ref${operator}}`;
    let execution = new DurableExecution(source, { fs, commands });
    try {
      const baseline = new DurableExecution(source, { fs, commands }); await baseline.run();
      assert.equal(baseline.result.exitCode, 0);
      assert.deepEqual(JSON.parse(baseline.snapshot()).variables.selected, operator === ':-fallback' || operator === '' ? [120, 254]
        : operator === '#?' || operator === ':1' ? [254] : operator === '@Q' ? "$'x\\376'" : [88, 254]);
      for (let count = 0; count < 120 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished');
      assert.deepEqual(JSON.parse(execution.snapshot()).variables, JSON.parse(baseline.snapshot()).variables);
    } finally { await fs.destroy(); }
  });
}

test('indirect frame ownership, lookup passes and selected keys reject malformed snapshots', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "a=(zero one); i=0; ref='a[i++]'; selected=${!ref^^}; selected=${!ref:-fallback}";
  let execution = new DurableExecution(source, { fs, commands });
  let children = 0, selections = 0, plain = 0;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
      const owner = state.frames.findIndex((frame: { kind: string; indirect?: unknown }) => frame.kind === 'parameter' && frame.indirect);
      if (owner >= 0) {
        for (const changes of [{ reference: 0 }, { pass: 0 }, { pass: 3 }, { unreadable: 'yes' }, { kind: 'scalar' },
          { key: 'x', kind: 'indexed' }, { key: '-1', kind: 'indexed', unreadable: false }, { key: '', kind: 'associative', unreadable: false }]) {
          const forged = JSON.parse(snapshot); Object.assign(forged.frames[owner].indirect, changes);
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands }), /snapshot/i, JSON.stringify(changes));
        }
        const child = state.frames.findIndex((frame: { kind: string }) => frame.kind === 'indirect-reference');
        if (child >= 0) {
          children++;
          for (const changes of [{ reference: 0 }, { name: 'other' }, { subscript: 'i--' }, { script: 1 }]) {
            const forged = JSON.parse(snapshot); Object.assign(forged.frames[child], changes);
            assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands }), /snapshot/i);
          }
          if (state.frames[child].phase === 'evaluate') {
            for (const changes of [{ phase: 'error', evaluation: null }, { arrayKind: 'associative' }]) {
              const forged = JSON.parse(snapshot); Object.assign(forged.frames[child], changes);
              assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands }), /snapshot/i, JSON.stringify(changes));
            }
          }
          const forged = JSON.parse(snapshot); forged.frames.splice(child);
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands }), /snapshot/i);
        } else {
          selections++;
          const forged = JSON.parse(snapshot); forged.frames[owner].indirect.key = null; forged.frames[owner].indirect.kind = null;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands }), /snapshot/i);
        }
        if (state.variables.i === '3') {
          plain++;
          const forged = JSON.parse(snapshot); forged.frames[owner].indirect.pass = 2;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands }), /snapshot/i);
        }
      }
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(children && selections && plain);
  } finally { await fs.destroy(); }
});

for (const [source, output] of [
  ["a=(zero one); i=0; ref='a[i++]'; { emit \"${!ref^^}\"; } | copy; emit $i", 'ONE0'],
  ["a=(zero one); i=0; ref='a[i++]'; emit \"${!ref^^}\" & wait; emit $i", 'ONE0'],
  ["a=(zero one); i=0; ref='a[i++]'; f(){ local -a a=(inner local); emit \"${!ref^^}\"; }; value=$(f); emit \"$value\"; emit $i", 'LOCAL0'],
] as const) test('indirect child scope retains lookup frames: ' + source, async () => {
  const fs = createMemoryFuseFileSystem(); let emissions = 0;
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { emissions++; await context.stdout.write(new TextEncoder().encode(context.args.join(''))); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { for await (const chunk of context.stdin) await context.stdout.write(chunk); return { exitCode: 0 }; } },
  ]);
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 240 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), output); assert.equal(execution.result.stderr.length, 0);
    assert.equal(emissions, output === 'LOCAL0' ? 3 : 2);
  } finally { await fs.destroy(); }
});

test('indirect targets parsed from raw source bytes preserve their source identity', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = Uint8Array.from(new TextEncoder().encode("declare -A a; a['X']=selected; ref='a[X]'; selected=${!ref}").map(byte => byte === 88 ? 255 : byte));
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 120 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(JSON.parse(execution.snapshot()).variables.selected, 'selected');
  } finally { await fs.destroy(); }
});
