import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('declaration listings retain variable kinds, quoting and unassigned state across checkpoints', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const fixtures = [
    { source: "x='space $value'; a=([2]=two [5]='space value'); declare -p x a", output: 'declare -- x="space \\$value"\ndeclare -a a=([2]="two" [5]="space value")\n' },
    { source: "x=one; export x; declare -p x", output: 'declare -x x="one"\n' },
    { source: 'declare x; declare -a a; declare -A b; declare -p x a b', output: 'declare -- x\ndeclare -a a\ndeclare -A b\n' },
    { source: 'x=; a=(); declare -A b=(); declare -p x a b', output: 'declare -- x=""\ndeclare -a a=()\ndeclare -A b=()\n' },
    { source: "x=$'\\377\\n'; declare -p x", output: "declare -- x=$'\\377\\n'\n" },
  ];
  try {
    for (const fixture of fixtures) {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output, fixture.source);
    }
  } finally { await fs.destroy(); }
});

test('local declaration listings select the current function scope and preserve missing-name status', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'x=global; f() { local x=one; local -p x; declare -p x; }; f; declare -p x missing';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -- x="one"\ndeclare -- x="one"\ndeclare -- x="global"\n');
    assert.match(new TextDecoder().decode(execution.result.stderr), /missing: not found/);
  } finally { await fs.destroy(); }
});

test('unassigned declarations remain distinct from initialized empty arrays under nounset', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures = [
    { setup: 'declare x', status: 127, rows: [] },
    { setup: 'declare -a x', status: 127, rows: [] },
    { setup: 'declare -A x', status: 127, rows: [] },
    { setup: 'x=()', status: 0, rows: [['0']] },
    { setup: 'declare -A x=()', status: 0, rows: [['0']] },
  ];
  try {
    for (const fixture of fixtures) {
      const source = fixture.setup + '; set -u; record "$((x))"';
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status, fixture.setup);
      assert.deepEqual(rows.splice(0), fixture.rows, fixture.setup);
    }
  } finally { await fs.destroy(); }
});

test('declaration listings distinguish local declarations from temporary scopes and retain ordered selection', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `x=global; x=temp declare -p x; declare -p x;
    f() { local zz=last aa=first; local -p; local x=own; x=temp local -p x; x=temp eval 'local -p x; local x; local -p x'; local -p x; (local -p x); };
    f; g() { local -p x; }; x=temp g`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), [
      'declare -x x="temp"', 'declare -- x="global"', 'declare -- aa="first"', 'declare -- zz="last"',
      'declare -x x="temp"', 'declare -- x="own"', 'declare -- x="own"', '',
    ].join('\n'));
    assert.equal(new TextDecoder().decode(execution.result.stderr).split('x: not found').length - 1, 3);
  } finally { await fs.destroy(); }
});

test('empty appends, element removals and local restoration preserve declaration initialization', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `declare x; declare -a a; unset 'a[0]'; declare -p x a;
    x+=; a+=(); declare -p x a; a[2]=value; unset 'a[2]'; declare -p a;
    declare y; f() { local y; y=inner; local -p y; }; f; declare -p y;
    declare z; z[3]=three; declare -p z; declare q; unset 'q[1]'; declare -p q`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), [
      'declare -- x', 'declare -a a', 'declare -- x=""', 'declare -a a=()', 'declare -a a=()',
      'declare -- y="inner"', 'declare -- y', 'declare -a z=([3]="three")', 'declare -- q', '',
    ].join('\n'));
    assert.match(new TextDecoder().decode(execution.result.stderr), /q: not an array variable/);
  } finally { await fs.destroy(); }
});

test('repeated local declarations retain array types and failed local declarations install no variables', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const fixtures = [
    { source: 'f() { local -a a=(one two); local a=next; local -p a; }; f', output: 'declare -a a=([0]="next" [1]="two")\n', status: 0 },
    { source: 'local -a x; declare -p x', output: '', status: 1 },
    { source: 'f() { (local x=child; local -p x); local -p x; }; x=temp f', output: 'declare -x x="child"\n', status: 1 },
    { source: 'f() { local -a x=(one); unset x; local -p x; local -a x; local -p x; }; f', output: 'declare -- x\ndeclare -a x\n', status: 0 },
    { source: "f() { local x=one; unset 'x[0]'; local -p x; }; f", output: 'declare -- x\n', status: 0 },
    { source: "f() { local x=one; export x; unset 'x[0]'; local -p x; }; f", output: 'declare -- x\n', status: 0 },
    { source: 'f() { local x=one; local --; }; f', output: 'declare -- x="one"\n', status: 0 },
  ];
  try {
    for (const fixture of fixtures) {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status, fixture.source);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output, fixture.source);
    }
  } finally { await fs.destroy(); }
});

test('name enumeration skips unassigned declarations while listings include them and omit invalid imported names', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'declare pre_a; declare -a pre_b; pre_c=(); export pre_d; pre_names=${!pre_@}; declare -p';
  let execution = new DurableExecution(source, { fs, commands, env: { 'bad-name': 'hidden' } });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout).split('\n').filter(line => !line.startsWith('declare -i RANDOM=') && !line.startsWith('declare -i SRANDOM=') && !line.startsWith('declare -i SECONDS=') && !line.startsWith('declare -- EPOCHSECONDS=') && !line.startsWith('declare -- EPOCHREALTIME=')).join('\n'), "declare -i BASHPID=\"2\"\ndeclare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\ndeclare -- BASH_ARGV0=\"safe-bash-core-durable\"\ndeclare -- BASH_COMMAND=\"declare -p\"\ndeclare -a BASH_LINENO=()\ndeclare -a BASH_SOURCE=()\ndeclare -- BASH_SUBSHELL=\"0\"\ndeclare -a FUNCNAME\ndeclare -- LINENO=\"1\"\ndeclare -- OPTERR=\"1\"\ndeclare -i OPTIND=\"1\"\ndeclare -a PIPESTATUS=([0]=\"0\")\ndeclare -ir PPID=\"1\"\ndeclare -- pre_a\ndeclare -a pre_b\ndeclare -a pre_c=()\ndeclare -x pre_d\ndeclare -- pre_names=\"pre_c\"\n");
  } finally { await fs.destroy(); }
});

test('declaration output resumes through bounded pipes, closed descriptors and retained files', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const fixtures = [
    { source: 'x=one; y=two; declare -p x y | while IFS= read -r line; do declare -p line; done', output: 'declare -- line="declare -- x=\\"one\\""\ndeclare -- line="declare -- y=\\"two\\""\n', status: 0 },
    { source: 'x=one; declare -p x >&-; declare -p x', output: 'declare -- x="one"\n', status: 0 },
    { source: 'x=one; y=two; declare -p x y >/list; while IFS= read -r line; do declare -p line; done </list', output: 'declare -- line="declare -- x=\\"one\\""\ndeclare -- line="declare -- y=\\"two\\""\n', status: 0 },
  ];
  try {
    for (const fixture of fixtures) {
      let execution = new DurableExecution(fixture.source, { fs, commands, limits: { maxPipelineBytes: 3 } });
      for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status, fixture.source);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output, fixture.source);
    }
  } finally { await fs.destroy(); }
});

test('declaration checkpoints reject malformed listings, unassigned bindings and local markers before output', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'declare x; declare -a a; f() { local y; declare -p x a y; }; f';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let snapshot = '';
    for (let count = 0; count < 150; count++) {
      if ((await execution.step()).kind === 'before-declaration-list') { snapshot = execution.snapshot(); break; }
    }
    assert.ok(snapshot);
    for (const mutation of ['cursor', 'names', 'null', 'flag', 'phase', 'unset', 'array', 'unassigned', 'local', 'version']) {
      const state = JSON.parse(snapshot), frame = state.frames.at(-1);
      if (mutation === 'cursor') frame.index = frame.names.length;
      if (mutation === 'names') frame.names = ['forged'];
      if (mutation === 'null') frame.names = null;
      if (mutation === 'flag') frame.listing = false;
      if (mutation === 'phase') frame.phase = 'apply';
      if (mutation === 'unset') state.variables.x.elements = [];
      if (mutation === 'array') state.variables.a.elements.push(['0', 'forged']);
      if (mutation === 'unassigned') state.variables.a.unassigned = false;
      if (mutation === 'local') state.frames.find((frame: { kind: string }) => frame.kind === 'call').locals.y.declared = false;
      if (mutation === 'version') state.version = 65;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, limits: { maxPatternSteps: JSON.parse(snapshot).patternSteps } });
    await assert.rejects(restored.step(), /Pattern work limit/);
    assert.equal(restored.result.stdout.length, 0);
  } finally { await fs.destroy(); }
});
