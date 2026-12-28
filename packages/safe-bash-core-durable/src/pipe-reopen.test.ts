import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Description, Snapshot } from './machine.js';

const fixtures: [string, string][] = [
  ['exec {rw}<> <(:); wait "$!"; emit x >&"$rw"; exec {w}>/dev/fd/$rw; exec {rw}<&-; exec {r}</dev/fd/$w; exec {w}>&-; read -N1 -u"$r" value; exec {r}<&-; declare -p value', 'declare -- value="x"\n'],
  ['exec {rw}<> <(:); wait "$!"; : | { emit x >&"$rw"; read -N1 -u"$rw" value; declare -p value; }; exec {rw}<&-', 'declare -- value="x"\n'],
  ['f(){ exec {rw}<> <(:); wait "$!"; return 7; }; f; status=$?; emit x >&"$rw"; read -N1 -u"$rw" value; exec {rw}<&-; declare -p status value', 'declare -- status="7"\ndeclare -- value="x"\n'],
  ['(exec {rw}<> <(:); wait "$!"; exit 7); status=$?; declare -p status', 'declare -- status="7"\n'],
  ['exec {r}< <(:); wait "$!"; exec {w}>/dev/fd/$r; emit x >&"$w"; read -N1 -u"$r" value; exec {w}>&-; exec {r}<&-; declare -p value', 'declare -- value="x"\n'],
  ['exec {w}> >(:); wait "$!"; exec {r}</dev/fd/$w; emit x >&"$w"; read -N1 -u"$r" value; exec {w}>&-; exec {r}<&-; declare -p value', 'declare -- value="x"\n'],
  ['exec {rw}<> <(:); wait "$!"; emit x >&"$rw"; read -N1 -u"$rw" value; exec {rw}<&-; declare -p value', 'declare -- value="x"\n'],
  ['exec {rw}<> <(:); wait "$!"; exec 9<&"$rw"; exec {rw}<&-; emit x >&9; read -N1 -u9 value; exec 9<&-; declare -p value', 'declare -- value="x"\n'],
  ['exec {rw}<> <(:); wait "$!"; (emit x >&"$rw"; read -N1 -u"$rw" value; declare -p value); exec {rw}<&-', 'declare -- value="x"\n'],
  ['exec {rw}<> <(:); wait "$!"; f(){ emit x >&"$rw"; read -N1 -u"$rw" value; declare -p value; }; f & wait "$!"; exec {rw}<&-', 'declare -- value="x"\n'],
  ['emit x | { exec 3<>/dev/stdin; read -N1 -u3 value; declare -p value; exec 3<&-; }', 'declare -- value="x"\n'],
  ['exec {w}> >(:); wait "$!"; exec {alias}>/dev/fd/$w; emit x >&"$alias"; status=$?; exec {alias}>&-; exec {w}>&-; declare -p status', 'declare -- status="141"\n'],
  ['exec {r}< <(:); wait "$!"; exec {w}>/dev/fd/$r; exec {w}>&-; read -u"$r" value; status=$?; exec {r}<&-; declare -p status', 'declare -- status="1"\n'],
];
for (const restore of [false, true]) for (const [source, expected] of fixtures) test('pipe reopens retain independent read/write directions: ' + restore + '/' + source, async () => {
  const fs = createMemoryFuseFileSystem(); let emissions = 0;
  const commands = new CommandRegistry([{ name: 'emit', execute: async context => { emissions++; await context.stdout.write(new TextEncoder().encode(context.args.join(''))); return { exitCode: 0 }; } }]);
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
    for (let steps = 0; steps < 650 && execution.executionState !== 'finished'; steps++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), expected); assert.equal(new TextDecoder().decode(execution.result.stderr), '');
    assert.equal(emissions, source.includes('emit ') ? 1 : 0);
    const state = JSON.parse(execution.snapshot()) as Snapshot;
    assert.deepEqual(state.pipes, {}); assert.deepEqual(state.retainedEndpoints, []); assert.deepEqual(state.tasks, {});
    assert.equal(Object.values(state.descriptions).some(description => description.kind === 'pipe'), false);
  } finally { await fs.destroy(); }
});

for (const source of [': | : 0<&-', ': | { exec 0<&-; :; }']) test('restore rejects closing an endpoint still held by a read/write alias: ' + source, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let checked = false;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let steps = 0; steps < 100 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step(), saved = execution.snapshot();
      const state = JSON.parse(saved) as Snapshot;
      if (event.kind === 'before-pipe-close') {
        for (const task of Object.values(state.tasks)) {
          const frame = task.frames.find(frame => (frame.kind === 'simple' || frame.kind === 'redirect') && frame.close === event.descriptor);
          if (!frame) continue;
          const description: Description = state.descriptions[event.descriptor]!;
          assert.equal(description.kind, 'pipe');
          const alias = description.pipe + ':rw';
          state.descriptions[alias] = { ...description, mode: 'rw' };
          task.fds['9'] = alias;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
          checked = true;
        }
      }
      execution = DurableExecution.restore(source, saved, { fs, commands });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(checked);
  } finally { await fs.destroy(); }
});

test('restore rejects closing an endpoint retained by replacement command I/O', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([{ name: 'consume', execute: () => ({ exitCode: 0 }) }]);
  const source = ': | exec consume'; let checked = false;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let steps = 0; steps < 100 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step(), saved = execution.snapshot(), state = JSON.parse(saved) as Snapshot;
      if (event.kind === 'before-invocation') {
        const task = Object.values(state.tasks).find(task => task.frames.some(frame => frame.kind === 'simple' && frame.invocation?.id === event.invocation))!;
        const frame = task.frames.at(-1)!; assert.equal(frame.kind, 'simple'); assert.ok(frame.exec);
        const descriptor = frame.invocation!.context.fds['0']!, description = state.descriptions[descriptor]!;
        assert.equal(description.kind, 'pipe');
        const alias = description.pipe + ':rw'; state.descriptions[alias] = { ...description, mode: 'rw' };
        frame.invocation!.context.fds['0'] = alias; frame.close = descriptor;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
        checked = true;
      }
      execution = DurableExecution.restore(source, saved, { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(checked);
  } finally { await fs.destroy(); }
});

test('source reopens a write-only pipe path and waits for a signal to close its writer', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'emit', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args[0]!)); return { exitCode: 0 }; } }]);
  const source = `exec {w}> >(:); wait "$!"; exec {r}</dev/fd/$w; emit "value=ok; return\n" >&"$w"; trap 'exec {w}>&-' USR1; source /dev/fd/$w; exec {r}<&-; declare -p value`;
  let delivered = false;
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 64 } });
    for (let steps = 0; steps < 250 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step();
      const saved = JSON.parse(execution.snapshot()) as Snapshot;
      const frame = saved.frames.find(entry => entry.kind === 'source');
      if (event.kind === 'before-source-read' && frame?.kind === 'source' && frame.stream?.bytes.length && !delivered) {
        assert.equal(saved.variables.value, undefined);
        execution.deliverSignal('USR1'); delivered = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(delivered); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -- value="ok"\n'); assert.equal(execution.result.stderr.length, 0);
    assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).pipes, {});
  } finally { await fs.destroy(); }
});

test('cancellation retires commands holding reopened read/write pipe aliases', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), started = Promise.withResolvers<void>();
  let cancelled = 0;
  const commands = new CommandRegistry([{ name: 'hold', execute: context => new Promise((_resolve, reject) => {
    context.signal.addEventListener('abort', () => { cancelled++; reject(context.signal.reason); }, { once: true });
    started.resolve();
  }) }]);
  const execution = new DurableExecution('exec {rw}<> <(:); wait "$!"; exec 9<&"$rw"; hold <&9 >&9', { fs, commands, signal: controller.signal });
  const reason = new Error('cancel reopened aliases'), stopped = assert.rejects(execution.run(), error => error === reason);
  try {
    await started.promise; controller.abort(reason); await stopped;
    assert.equal(cancelled, 1); assert.equal(execution.invocations.size, 0);
    assert.ok(await fs.getattr(fs.root));
  } finally { controller.abort(reason); await stopped; await fs.destroy(); }
});
