import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('declaration export attributes preserve visible, temporary and hidden global bindings across every checkpoint', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const fixtures = [
    { source: 'declare -x a; declare -p a; declare +x a; declare -p a', output: 'declare -x a\ndeclare -- a\n' },
    { source: 'a=one; typeset +x -x a; declare -p a; typeset -x a; declare -p a', output: 'declare -- a="one"\ndeclare -x a="one"\n' },
    { source: 'a=root; f() { local a=inner; declare -gx a=changed; declare -p a; }; f; declare -p a', output: 'declare -- a="inner"\ndeclare -x a="changed"\n' },
    { source: 'export a=root; f() { local a=inner; declare -g +x a=changed; declare -p a; }; f; declare -p a', output: 'declare -x a="inner"\ndeclare -- a="changed"\n' },
    { source: 'a=root; f() { local a=inner; declare -gx a=first; g; declare -p a; }; g() { local a=second; declare -g a+=last; declare -p a; }; f; declare -p a', output: 'declare -- a="second"\ndeclare -- a="inner"\ndeclare -x a="firstlast"\n' },
    { source: 'a=old; a=temp declare -x a=new; declare -p a; a=temp declare +x a=ignored; declare -p a', output: 'declare -x a="new"\ndeclare -x a="new"\n' },
    { source: 'a=old; a=temp declare +x -x a=new; declare -p a', output: 'declare -- a="new"\n' },
    { source: 'export a=old; a=temp declare +x -x a=new; declare -p a', output: 'declare -x a="new"\n' },
    { source: 'a=(old last); f() { local a=inner; declare -gx a+=new; declare -p a; }; f; declare -p a', output: 'declare -a a=([0]="innernew")\ndeclare -ax a=([0]="old" [1]="last")\n' },
    { source: 'a=(old last); declare -gx a=new; declare -p a', output: 'declare -ax a=([0]="new" [1]="last")\n' },
    { source: 'a=(old last); f() { local -A a=([key]=inner); declare -gx a=new; declare -p a; }; f; declare -p a', output: 'declare -a a=([0]="new")\ndeclare -ax a=([0]="old" [1]="last")\n' },
    { source: 'a=old; a=temp declare -x a[2]=new; declare -p a', output: 'declare -a a=([0]="old" [2]="new")\n' },
    { source: 'a=root; f() { a=temp local +x a; declare -p a; }; f; declare -p a', output: 'declare -- a="temp"\ndeclare -- a="root"\n' },
    { source: 'a=root; f() { local -x a[1]=new; declare -p a; }; f; declare -p a', output: 'declare -ax a=([1]="new")\ndeclare -- a="root"\n' },
    { source: 'a=root; f() { local a=inner; declare -gx a[1]=new; declare -p a; }; f; declare -p a', output: 'declare -a a=([0]="inner" [1]="new")\ndeclare -ax a=([0]="root")\n' },
    { source: 'declare -ax a=(new) b=$(declare -p a); declare -p a b', output: 'declare -ax a=([0]="new")\ndeclare -ax b=([0]="declare -a a=([0]=\\"new\\")")\n' },
    { source: 'declare +x -A a=(key value); declare -p a', output: 'declare -A a=([key]="value" )\n' },
    { source: 'declare -A a=([key]=old); declare -ax a; declare -p a', output: 'declare -A a=([key]="old" )\n' },
    { source: 'a=root; f() { local a=inner; declare -g +g a=changed; declare -p a; }; f; declare -p a', output: 'declare -- a="inner"\ndeclare -- a="changed"\n' },
  ];
  try {
    for (const fixture of fixtures) {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 700 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished', fixture.source);
      assert.equal(execution.result.exitCode, 0, fixture.source);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output, fixture.source);
    }
  } finally { await fs.destroy(); }
});

test('hidden export updates survive signals and return unwinding while child environments remain isolated', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `a=root; trap 'declare -g +x a+=signal' USR1;
    f() { local a=inner; declare -gx a=changed; (declare -gx a=child); return; }; f; declare -p a;
    { f; declare -p a; } | while IFS= read -r line; do declare -p line; done; declare -p a`;
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 3 } }), signalled = false;
  try {
    for (let count = 0; count < 1600 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'after-command' && JSON.parse(execution.snapshot()).globalWrites.a?.exported) {
        execution.deliverSignal('USR1'); signalled = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true);
    assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -- a="changedsignal"\ndeclare -- line="declare -x a=\\"changed\\""\ndeclare -- a="changedsignal"\n');
    assert.deepEqual(JSON.parse(execution.snapshot()).globalWrites, {});
  } finally { await fs.destroy(); }
});

test('declaration attributes control host command environments after restores', async () => {
  const fs = createMemoryFuseFileSystem(), rows: unknown[] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push(context.env.a ?? null); return { exitCode: 0 }; } }]);
  const source = 'declare -x a=outer; record; f() { local +x a=inner; record; declare -gx a=global; }; f; record; declare +x a; record';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows, ['outer', null, 'global', null]);
  } finally { await fs.destroy(); }
});

test('export snapshots reject forged option selections and malformed hidden export state before effects', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'a=root; f() { local a=inner; declare -gx a=changed; declare -p a; }; f';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let declaration = '', written = '';
    for (let count = 0; count < 150 && !written; count++) {
      const event = await execution.step(), snapshot = execution.snapshot();
      if (event.kind === 'before-declaration' && event.argument === 'a=changed') declaration = snapshot;
      if (JSON.parse(snapshot).globalWrites.a?.exported) written = snapshot;
    }
    assert.ok(declaration); assert.ok(written);
    for (const field of ['exportSet', 'exportUnset']) {
      const state = JSON.parse(declaration); state.frames.at(-1)[field] = !state.frames.at(-1)[field];
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
    }
    for (const binding of ['legacy', { value: 'changed' }, { value: 'changed', exported: 'yes' }, { value: null, exported: true }]) {
      const state = JSON.parse(written); state.globalWrites.a = binding;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
    }
    const state = JSON.parse(written); state.version = 71;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
  } finally { await fs.destroy(); }
});

test('export-filtered declaration listings and explicit print operands never change attributes', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'a=one; declare -x b=two; declare -x; declare -xp a; declare +xp b; declare +xp; f() { local -x c=three; local d=four; local -x; }; f';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 3 } });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout).split('\n').filter(line => !line.startsWith('declare -i RANDOM=') && !line.startsWith('declare -i SRANDOM=') && !line.startsWith('declare -i SECONDS=') && !line.startsWith('declare -- EPOCHSECONDS=') && !line.startsWith('declare -- EPOCHREALTIME=')).join('\n'), [
      'declare -x b="two"', 'declare -- a="one"', 'declare -x b="two"',
      'declare -i BASHPID="2"\ndeclare -a BASH_ARGC=([0]="0")\ndeclare -a BASH_ARGV=()\ndeclare -- BASH_ARGV0="safe-bash-core-durable"\ndeclare -- BASH_COMMAND="declare +xp"\ndeclare -a BASH_LINENO=()\ndeclare -a BASH_SOURCE=()\ndeclare -- BASH_SUBSHELL="0"\ndeclare -a FUNCNAME\ndeclare -- LINENO="1"\ndeclare -- OPTERR="1"', 'declare -i OPTIND="1"', 'declare -a PIPESTATUS=([0]="0")', 'declare -ir PPID="1"', 'declare -- a="one"', 'declare -x b="two"', 'declare -x c="three"', 'declare -- d="four"', '',
    ].join('\n'));
  } finally { await fs.destroy(); }
});
