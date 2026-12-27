import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

test('global declarations update shadowed globals while local and temporary bindings remain visible across restore', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const fixtures = [
    { source: 'a=global; f() { local a=local; declare -g a=changed; declare -p a; }; f; declare -p a', output: 'declare -- a="local"\ndeclare -- a="changed"\n' },
    { source: 'a=global; f() { local a=outer; g; declare -p a; }; g() { local a=inner; declare -g a=changed; declare -p a; }; f; declare -p a', output: 'declare -- a="inner"\ndeclare -- a="outer"\ndeclare -- a="changed"\n' },
    { source: 'f() { local a=local; declare -g a=global; declare -p a; }; f; declare -p a', output: 'declare -- a="local"\ndeclare -- a="global"\n' },
    { source: 'a=global; f() { declare -g a=changed; declare -p a; }; a=temp f; declare -p a', output: 'declare -x a="temp"\ndeclare -- a="changed"\n' },
    { source: 'a=global; a=temp eval \'declare -g a=changed; declare -p a\'; declare -p a', output: 'declare -x a="temp"\ndeclare -- a="changed"\n' },
    { source: 'a=global; f() { local a=local; declare -gp a; }; f; declare -p a', output: 'declare -- a="local"\ndeclare -- a="global"\n' },
    { source: 'a=global; f() { local a=local; declare -ga a=(changed); declare -p a; }; f; declare -p a', output: 'declare -- a="local"\ndeclare -a a=([0]="changed")\n' },
    { source: 'a=(root last); f() { local a=local; declare -ga a[-1]=changed; declare -p a; }; f; declare -p a', output: 'declare -a a=([0]="changed")\ndeclare -a a=([0]="root" [1]="last")\n' },
    { source: 'a=root; f() { local -A a=([key]=inner); declare -ga a[1]=new; declare -p a; }; f; declare -p a', output: 'declare -A a=([1]="new" [key]="inner" )\ndeclare -a a=([0]="root")\n' },
    { source: 'f() { local a=inner; declare -gA a[key]=new; declare -p a; }; f; declare -p a', output: 'declare -a a=([0]="new")\ndeclare -A a=()\n' },
    { source: 'a=root; a=temp eval \'declare -gA a=([key]=changed); declare -p a\'; declare -p a', output: 'declare -Ax a=([key]="changed" )\ndeclare -A a=([0]="root" )\n' },
  ];
  try {
    for (const fixture of fixtures) {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0, fixture.source);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output, fixture.source);
    }
  } finally { await fs.destroy(); }
});

test('global updates inside child shells and streaming pipeline functions remain isolated from the parent', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const body = 'a=root; f() { local a=inner; declare -g a+=next; declare -p a; }; ';
  const fixtures = [
    { source: body + '(f; declare -p a); declare -p a', output: 'declare -- a="inner"\ndeclare -- a="rootnext"\ndeclare -- a="root"\n' },
    { source: body + 'value=$(f; declare -p a); declare -p a; IFS= read -r line <<<"$value"; declare -p line', output: 'declare -- a="root"\ndeclare -- line="declare -- a=\\"inner\\""\n' },
    { source: body + '{ f; declare -p a; } | { while IFS= read -r line; do declare -p line; done; }; declare -p a', output: 'declare -- line="declare -- a=\\"inner\\""\ndeclare -- line="declare -- a=\\"rootnext\\""\ndeclare -- a="root"\n' },
  ];
  try {
    for (const fixture of fixtures) {
      let execution = new DurableExecution(fixture.source, { fs, commands, limits: { maxPipelineBytes: 3 } });
      for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0, fixture.source);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output, fixture.source);
    }
  } finally { await fs.destroy(); }
});

test('sourced global declarations preserve their temporary source binding and update the caller global', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  await writeFuseFile(fs, '/source', new TextEncoder().encode('declare -g a=changed; declare -p a'));
  const source = 'a=global; a=temp source /source; declare -p a';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -x a="temp"\ndeclare -- a="changed"\n');
  } finally { await fs.destroy(); }
});

test('global writes survive signal handlers and return unwinding while child writes are discarded', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'a=root; trap \'declare -g a+=signal\' USR1; f() { local a=inner; declare -g a=changed; (declare -g a=child); declare -p a; return; }; f; declare -p a';
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'after-command' && JSON.parse(execution.snapshot()).globalWrites.a?.value === 'changed') {
        execution.deliverSignal('USR1'); signalled = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -- a="inner"\ndeclare -- a="changedsignal"\n');
    assert.deepEqual(JSON.parse(execution.snapshot()).globalWrites, {});
  } finally { await fs.destroy(); }
});

test('global snapshots reject malformed hidden bindings, orphan writes and forged declaration scope', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'a=root; f() { local a=inner; declare -g a=changed; declare -p a; }; f';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let declaration = '', written = '';
    for (let count = 0; count < 150 && !written; count++) {
      const event = await execution.step(), snapshot = execution.snapshot(), state = JSON.parse(snapshot);
      if (event.kind === 'before-declaration' && event.argument === 'a=changed') declaration = snapshot;
      if (state.globalWrites.a?.value === 'changed') written = snapshot;
    }
    assert.ok(declaration); assert.ok(written);
    for (const patch of [null, { a: null }, { a: { kind: 'invalid' } }, { orphan: 'value' }]) {
      const state = JSON.parse(written); state.globalWrites = patch;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
    }
    const state = JSON.parse(declaration); state.frames.at(-1).global = false;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
    const prior = JSON.parse(written); prior.version = 69;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(prior), { fs, commands }), /snapshot/i);
  } finally { await fs.destroy(); }
});
