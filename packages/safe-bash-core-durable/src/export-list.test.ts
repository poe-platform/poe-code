import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

test('export listings retain sorted scalars, arrays, raw bytes and unassigned bindings across checkpoints', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const setup = `private=hidden; export z='space $value' empty= missing bytes=$'\\377'; declare -a a; export a; items=([2]=two); export items; declare -A map=([key]=value); export map`;
  const output = 'declare -ax a\ndeclare -x bytes=$\'\\377\'\ndeclare -x empty=""\ndeclare -ax items=([2]="two")\ndeclare -Ax map=([key]="value" )\ndeclare -x missing\ndeclare -x z="space \\$value"\n';
  try {
    for (const builtin of ['export', 'export -p', 'export -n', 'export -np', 'export -pn', 'export -pp', 'export --']) {
      const source = setup + '; ' + builtin;
      let execution = new DurableExecution(source, { fs, commands, env: { 'bad-name': 'hidden' } });
      for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0, builtin);
      assert.equal(new TextDecoder().decode(execution.result.stdout), output, builtin);
    }
  } finally { await fs.destroy(); }
});

test('export listings ignore command prefixes and retain local and child scope visibility', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `export x=outer; x=temporary y=temporary export -p; f() { local x=local; export; (export x=child; export); export; }; f; export; export -n x; x=temporary export`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), ['outer', 'local', 'child', 'local', 'outer'].map(value => `declare -x x="${value}"\n`).join(''));
  } finally { await fs.destroy(); }
});

test('temporary locale prefixes control export quoting without changing listed bindings', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const fixtures = [
    { source: 'export x=é; LC_ALL=C x=temporary export -p', output: "declare -x x=$'\\303\\251'\n" },
    { source: 'export x=é; LC_CTYPE=C export -p', output: "declare -x x=$'\\303\\251'\n" },
    { source: 'export x=é; LANG=C export -p', output: "declare -x x=$'\\303\\251'\n" },
    { source: 'LC_ALL=C; export x=é; LC_ALL=C.UTF-8 export -p', output: 'declare -x x="é"\n' },
    { source: 'LC_ALL=C; export x=é; LC_CTYPE=C.UTF-8 export -p', output: "declare -x x=$'\\303\\251'\n" },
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

test('export options with operands still change bindings and pause before each write', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'x=one; export -p x y=two; export -np x=next; export -p missing; export -n missing; declare -p x y missing';
  let execution = new DurableExecution(source, { fs, commands });
  const operands: unknown[] = [];
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-declaration' && event.name === 'export') operands.push(event.argument);
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(operands, ['x', 'y=two', 'x=next', 'missing', 'missing']);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -- x="next"\ndeclare -x y="two"\ndeclare -- missing\n');
  } finally { await fs.destroy(); }
});

test('export listing output survives bounded streaming, retained files and closed descriptors', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `export x=one y=two; export -p | while IFS= read -r line; do declare -p line; done; export -p >/exports; export -p >&-`;
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 3 } });
  try {
    for (let count = 0; count < 1300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -- line="declare -x x=\\"one\\""\ndeclare -- line="declare -x y=\\"two\\""\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/exports')), 'declare -x x="one"\ndeclare -x y="two"\n');
    assert.match(new TextDecoder().decode(execution.result.stderr), /export: write error: bad file descriptor/);
  } finally { await fs.destroy(); }
});

test('export continuations preserve completed writes and read changed values after a signal', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `trap 'x=signal' USR1; export x=one y=two; export -p`;
  let execution = new DurableExecution(source, { fs, commands }), listed = false, written = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-declaration' && event.name === 'export' && event.argument === 'y=two') {
        assert.equal(JSON.parse(execution.snapshot()).variables.x, 'one'); written = true;
      }
      if (event.kind === 'before-declaration-list' && event.name === 'export' && !listed) { execution.deliverSignal('USR1'); listed = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(written && listed);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -x x="signal"\ndeclare -x y="two"\n');
  } finally { await fs.destroy(); }
});

test('export snapshots reject inconsistent options, cursors and names and preserve work ceilings', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'export x=one y=two; export -np';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let snapshot = '';
    for (let count = 0; count < 150; count++) {
      if ((await execution.step()).kind === 'before-declaration-list') { snapshot = execution.snapshot(); break; }
    }
    assert.ok(snapshot);
    for (const mutation of ['mode', 'cursor', 'duplicate', 'name', 'phase', 'args', 'version']) {
      const state = JSON.parse(snapshot), frame = state.frames.at(-1);
      if (mutation === 'mode') frame.remove = false;
      if (mutation === 'cursor') frame.index = frame.names.length;
      if (mutation === 'duplicate') frame.names.push(frame.names[0]);
      if (mutation === 'name') frame.names[0] = 'bad-name';
      if (mutation === 'phase') frame.phase = 'apply';
      if (mutation === 'args') frame.args.push('extra');
      if (mutation === 'version') state.version = 74;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, limits: { maxPatternSteps: JSON.parse(snapshot).patternSteps } });
    await assert.rejects(restored.step(), /Pattern work limit/);
    assert.equal(restored.result.stdout.length, 0);
  } finally { await fs.destroy(); }
});

test('export option termination and invalid operands preserve status and later valid writes', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const fixtures = [
    { command: 'export -', status: 1, exported: false },
    { command: 'export +p', status: 1, exported: false },
    { command: 'export -q x', status: 2, exported: false },
    { command: 'export -nq x', status: 2, exported: false },
    { command: 'export -- -p x', status: 1, exported: true },
    { command: 'export -p -- x', status: 0, exported: true },
    { command: 'export -p invalid-name x', status: 1, exported: true },
    { command: "export -p $'\\377' x", status: 1, exported: true },
  ];
  try {
    for (const fixture of fixtures) {
      const source = 'x=one; ' + fixture.command;
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status, fixture.command);
      assert.equal(JSON.parse(execution.snapshot()).exported.includes('x'), fixture.exported, fixture.command);
      assert.equal(execution.result.stdout.length, 0);
    }
  } finally { await fs.destroy(); }
});

test('early pipe readers stop export listing writers and preserve pipefail after restoration', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  try {
    for (const pipefail of [false, true]) {
      const source = (pipefail ? 'set -o pipefail; ' : '') + 'export x=one y=two; export -p | read -n 1 byte';
      let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 3 } });
      for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, pipefail ? 141 : 0);
      assert.equal(execution.result.stdout.length, 0); assert.equal(execution.result.stderr.length, 0);
    }
  } finally { await fs.destroy(); }
});

test('live export pauses resume after completed appends and reject forged operand cursors', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), controller = new AbortController();
  const source = 'export x=a; export -p x+=b y=two; export';
  const execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  const reached = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'before-declaration' && event.argument === 'y=two') { reached.resolve(); return 'pause'; }
  } });
  const stopped = assert.rejects(running, reason => reason === controller.signal.reason);
  try {
    await reached.promise; await execution.pause();
    const checkpoint = execution.snapshot();
    assert.equal(JSON.parse(checkpoint).variables.x, 'ab');
    for (const mutation of ['cursor', 'mode', 'phase', 'names', 'option']) {
      const state = JSON.parse(checkpoint), frame = state.frames.at(-1);
      if (mutation === 'cursor') frame.index = 0;
      if (mutation === 'mode') frame.remove = true;
      if (mutation === 'phase') frame.phase = 'listing';
      if (mutation === 'names') frame.names = ['x'];
      if (mutation === 'option') frame.args[1] = '-q';
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
    controller.abort(); await stopped;
    const resumed = DurableExecution.restore(source, checkpoint, { fs, commands });
    await resumed.run();
    assert.equal(new TextDecoder().decode(resumed.result.stdout), 'declare -x x="ab"\ndeclare -x y="two"\n');
  } finally { controller.abort(); await stopped; await fs.destroy(); }
});
