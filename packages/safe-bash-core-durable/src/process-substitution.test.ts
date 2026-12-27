import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { openFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

const fixtures: [string, string][] = [
  ['copy <(emit abc)', 'abc'],
  ['send >(copy)', 'abc'],
  ['read -N3 value < <(emit abc); declare -p value', 'declare -- value="abc"\n'],
  ['f(){ copy "$1"; }; f <(emit abc)', 'abc'],
  ['for path in <(emit abc); do copy "$path"; done', 'abc'],
  ['copy <(emit a | copy) <(emit b)', 'ab'],
  ['copy <(copy <(emit abc))', 'abc'],
  [': <(exit 7); wait "$!"; status=$?; declare -p status; jobs -p', 'declare -- status="7"\n'],
  [': <(exit 7); wait; wait "$!"; status=$?; declare -p status', 'declare -- status="7"\n'],
  [': <(exit 7); wait -n; status=$?; declare -p status', 'declare -- status="127"\n'],
  ['value=parent; copy <(value=child; emit "$value"); declare -p value', 'childdeclare -- value="parent"\n'],
  ['set -m; copy <(emit abc); wait "$!"; jobs -p', 'abc'],
  ['copy ${unset:-<(emit abc)}', 'abc'],
  ['set=yes; copy ${set:+<(emit abc)}', 'abc'],
  ['value=$(copy <(emit abc)); declare -p value', 'declare -- value="abc"\n'],
  ['exec {input}< <(emit abc); read -N3 -u"$input" value; exec {input}<&-; wait "$!"; declare -p value', 'declare -- value="abc"\n'],
  ['exec > >(copy); emit abc; exec 1>&-; wait "$!"', 'abc'],

];
for (const restore of [false, true]) for (const [source, expected] of fixtures) test('process substitution streams with saved AST frames: ' + restore + '/' + source, async () => {
  const fs = createMemoryFuseFileSystem(); let emissions = 0;
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { emissions++; await context.stdout.write(new TextEncoder().encode(context.args.join(''))); return { exitCode: 0 }; } },
    { name: 'send', execute: async context => {
      const file = await openFuseFile(context.fs, context.args[0]!, { flag: 'w' });
      try { await context.fs.write!(file.ino, file.fh, 0n, new TextEncoder().encode('abc')); }
      finally { await file.release(); }
      return { exitCode: 0 };
    } },
    { name: 'copy', execute: async context => {
      if (!context.args.length) for await (const bytes of context.stdin!) await context.stdout.write(bytes);
      for (const path of context.args) {
        const file = await openFuseFile(context.fs, path, { flag: 'r' });
        try {
          while (true) { const bytes = await context.fs.read(file.ino, file.fh, 0n, 1); if (!bytes.length) break; await context.stdout.write(bytes); }
        } finally { await file.release(); }
      }
      return { exitCode: 0 };
    } },
  ]);
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1, maxCommands: 100 } });
    for (let steps = 0; steps < 500 && execution.executionState !== 'finished'; steps++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), expected); assert.equal(new TextDecoder().decode(execution.result.stderr), '');
    const state = JSON.parse(execution.snapshot()) as Snapshot;
    assert.deepEqual(state.pipes, {}); assert.deepEqual(state.tasks, {}); assert.equal(execution.invocations.size, 0);
    assert.equal(emissions, source.includes('emit a |') ? 2 : source.includes('emit ') ? 1 : 0);
  } finally { await fs.destroy(); }
});

test('process descriptors continue above 63 after the high descriptor range fills', async () => {
  const fs = createMemoryFuseFileSystem(); let paths: string[] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { paths = [...context.args]; return { exitCode: 0 }; } }]);
  try {
    const source = 'record ' + Array.from({ length: 70 }, () => '<(:)').join(' ');
    const execution = new DurableExecution(source, { fs, commands }); await execution.run();
    assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(paths, [...Array.from({ length: 59 }, (_, index) => 63 - index), 3, 4, ...Array.from({ length: 9 }, (_, index) => 64 + index)].map(fd => '/dev/fd/' + fd));
    assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).pipes, {});
  } finally { await fs.destroy(); }
});

for (const source of [
  'one <(yes); wait "$!"; status=$?; declare -p status',
  'for path in <(yes); do one "$path"; break; done; wait "$!"; status=$?; declare -p status',
]) test('an early process-substitution reader close releases its producer with SIGPIPE: ' + source, async () => {
  const fs = createMemoryFuseFileSystem(); let producers = 0, consumers = 0;
  const commands = new CommandRegistry([
    { name: 'yes', execute: async context => { producers++; while (true) await context.stdout.write(Uint8Array.of(120, 120, 120)); } },
    { name: 'one', execute: async context => {
      consumers++; const file = await openFuseFile(context.fs, context.args[0]!, { flag: 'r' });
      try { await context.stdout.write(await context.fs.read(file.ino, file.fh, 0n, 1)); }
      finally { await file.release(); }
      return { exitCode: 0 };
    } },
  ]);
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1, maxOutputBytes: 100 } });
    for (let steps = 0; steps < 250 && execution.executionState !== 'finished'; steps++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(producers, 1); assert.equal(consumers, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'xdeclare -- status="141"\n');
    assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).pipes, {});
  } finally { await fs.destroy(); }
});

test('a process-substitution consumer exiting early releases a blocked descriptor writer', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([
    { name: 'send', execute: async context => {
      const file = await openFuseFile(context.fs, context.args[0]!, { flag: 'w' });
      try { await context.fs.write!(file.ino, file.fh, 0n, new TextEncoder().encode('abcde')); }
      finally { await file.release(); }
      return { exitCode: 0 };
    } },
    { name: 'one', execute: async context => { for await (const bytes of context.stdin!) { await context.stdout.write(bytes.subarray(0, 1)); break; } return { exitCode: 0 }; } },
  ]);
  const source = 'send >(one); status=$?; wait "$!"; declare -p status';
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
    for (let steps = 0; steps < 250 && execution.executionState !== 'finished'; steps++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(new TextDecoder().decode(execution.result.stdout), 'adeclare -- status="141"\n');
    assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).pipes, {});
  } finally { await fs.destroy(); }
});

test('host signals terminate only the selected process-substitution task across restore', async () => {
  const fs = createMemoryFuseFileSystem(); let started = 0, stopped = 0, delivered = false;
  const commands = new CommandRegistry([
    { name: 'hold', execute: context => new Promise((_resolve, reject) => {
      started++; context.signal.addEventListener('abort', () => { stopped++; reject(context.signal.reason); }, { once: true });
    }) },
    { name: 'drain', execute: async context => {
      const file = await openFuseFile(context.fs, context.args[0]!, { flag: 'r' });
      try { while ((await context.fs.read(file.ino, file.fh, 0n, 1)).length) {} }
      finally { await file.release(); }
      return { exitCode: 0 };
    } },
  ]);
  const source = 'drain <(hold); wait "$!"; status=$?; declare -p status';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let steps = 0; steps < 250 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step();
      if (event.kind === 'command-started' && event.task && !delivered) { delivered = true; execution.deliverSignal('TERM', event.task); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(delivered); assert.equal(started, 1); assert.equal(stopped, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -- status="143"\n');
    assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).pipes, {});
  } finally { await fs.destroy(); }
});

test('process substitutions reject forged AST bodies, endpoint counts and release ownership before execution', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = ': <(effect)'; let before = false, started = false, closing = false;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let steps = 0; steps < 100 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step(), saved = execution.snapshot();
      const reject = (mutate: (state: Snapshot) => void): void => {
        const state = JSON.parse(saved) as Snapshot; mutate(state);
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid durable shell snapshot/);
      };
      if (event.kind === 'before-process-substitution') {
        before = true; assert.equal(calls, 0); assert.deepEqual((JSON.parse(saved) as Snapshot).tasks, {});
        reject(state => { const frame = state.frames.at(-1)!; assert.equal(frame.kind, 'process-start'); frame.body = 0; });
        reject(state => { const frame = state.frames.at(-1)!; assert.equal(frame.kind, 'process-start'); frame.mode = 'w'; });
      }
      if (event.kind === 'process-substitution-started') {
        started = true;
        reject(state => { const task = state.tasks[event.child]!, frame = task.frames[task.scope]!; assert.equal(frame.kind, 'background'); frame.substitution!.body = 0; });
        reject(state => { Object.values(state.pipes)[0]!.readers++; });
        reject(state => { const frame = state.frames.find(frame => frame.kind === 'and-or' && frame.processes)!; assert.equal(frame.kind, 'and-or'); frame.processes![0]!.descriptor = 'stdout'; });
      }
      if (event.kind === 'before-pipe-close' && (JSON.parse(saved) as Snapshot).closingEndpoint !== null) {
        closing = true;
        reject(state => { state.closingEndpoint = state.retainedEndpoints.length; });
        reject(state => { state.retainedEndpoints.push({ ...state.retainedEndpoints[0]! }); });
        reject(state => { state.retainedEndpoints[0]!.owner = String(state.nextTask); });
      }
      execution = DurableExecution.restore(source, saved, { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(before && started && closing); assert.equal(calls, 1);
  } finally { await fs.destroy(); }
});

test('global cancellation retires process-substitution command capabilities without destroying the filesystem', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reached = Promise.withResolvers<void>();
  let calls = 0, cancelled = 0;
  const commands = new CommandRegistry([{ name: 'hold', execute: context => new Promise((_resolve, reject) => {
    calls++; if (calls === 2) reached.resolve();
    context.signal.addEventListener('abort', () => { cancelled++; reject(context.signal.reason); }, { once: true });
  }) }]);
  const execution = new DurableExecution('hold <(hold)', { fs, commands, signal: controller.signal });
  const running = execution.run(), reason = new Error('cancel all');
  const stopped = assert.rejects(running, error => error === reason);
  try {
    await reached.promise; controller.abort(reason); await stopped;
    assert.equal(cancelled, 2); assert.equal(execution.invocations.size, 0);
    assert.ok(await fs.getattr(fs.root));
  } finally { controller.abort(reason); await stopped; await fs.destroy(); }
});

for (const [source, expected, effects] of [
  ['record \'<(effect)\' ">(effect)" $\'<(effect)\'', ['<(effect)', '>(effect)', '<(effect)'], 0],
  ['record ${missing:-<(effect)}', ['/dev/fd/63'], 1],
  ['present=x; record ${present:-<(effect)}', ['x'], 0],
  ['present=x; record ${present:+>(effect)}', ['/dev/fd/63'], 1],
  ['record prefix<(effect)suffix', ['prefix/dev/fd/63suffix'], 1],
  ['record <\\\n(effect)', ['/dev/fd/63'], 1],
  ['IFS=/; record <(effect)', ['/dev/fd/63'], 1],
] as const) test('process syntax preserves quoting, lazy operands and word concatenation: ' + source, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0; const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'effect', execute: () => { calls++; return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let steps = 0; steps < 200 && execution.executionState !== 'finished'; steps++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, effects); assert.deepEqual(rows, [expected]);
  } finally { await fs.destroy(); }
});

test('function rendering retains process-substitution operators without evaluating their bodies', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { calls++; return { exitCode: 0 }; } }]);
  try {
    const execution = new DurableExecution('f(){ effect <(:) >(:); }; declare -f f', { fs, commands }); await execution.run();
    assert.equal(execution.result.exitCode, 0); assert.equal(calls, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'f () \n{ \n    effect <(:) >(:)\n}\n');
  } finally { await fs.destroy(); }
});

for (const limit of ['maxTasks', 'maxJobs'] as const) test('process substitution enforces ' + limit + ' before launching a body', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { calls++; return { exitCode: 0 }; } }]);
  try {
    const execution = new DurableExecution(': <(effect)', { fs, commands, limits: { [limit]: 0 } });
    await assert.rejects(execution.run(), limit === 'maxTasks' ? /Task limit exceeded/ : /Job limit exceeded/); assert.equal(calls, 0);
  } finally { await fs.destroy(); }
});

for (const [source, expected, environment] of [
  ['a=old; a=new path=<(record "$a"); wait "$!"', 'new', undefined],
  ['a=old; a=new path=<(record "$a") :; wait "$!"', 'new', 'new'],
  ['a=old; a=new : <(record "$a"); wait "$!"', 'old', undefined],
] as const) test('process children inherit the environment at their expansion point: ' + source, async () => {
  const fs = createMemoryFuseFileSystem(); const values: string[] = [], environments: (string | undefined)[] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { environments.push(context.env.a); values.push(context.args[0]!); return { exitCode: 0 }; } }]);
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let steps = 0; steps < 150 && execution.executionState !== 'finished'; steps++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(values, [expected]); assert.deepEqual(environments, [environment]);
  } finally { await fs.destroy(); }
});

for (const source of [
  'f(){ exit 9; }; f <(yes)',
  'for p in <(yes); do exit 9; done',
]) test('shell exit unwinds live process descriptor scopes and releases blocked children: ' + source, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'yes', execute: async context => { calls++; while (true) await context.stdout.write(Uint8Array.of(120, 10)); } }]);
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1, maxOutputBytes: 100 } });
    for (let steps = 0; steps < 200 && execution.executionState !== 'finished'; steps++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 9); assert.equal(calls, 1);
    const state = JSON.parse(execution.snapshot()) as Snapshot; assert.deepEqual(state.pipes, {}); assert.deepEqual(state.retainedEndpoints, []);
  } finally { await fs.destroy(); }
});

test('a process child runs its own EXIT handler once while preserving its caller trap', async () => {
  const fs = createMemoryFuseFileSystem(); let reads = 0;
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => {
    reads++; const file = await openFuseFile(context.fs, context.args[0]!, { flag: 'r' });
    try { while (true) { const bytes = await context.fs.read(file.ino, file.fh, 0n, 1); if (!bytes.length) break; await context.stdout.write(bytes); } }
    finally { await file.release(); }
    return { exitCode: 0 };
  } }]);
  const source = 'trap \'parent=yes; declare -p parent\' EXIT; copy <(trap \'child=yes; declare -p child\' EXIT; :)';
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
    for (let steps = 0; steps < 300 && execution.executionState !== 'finished'; steps++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(reads, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -- child="yes"\ndeclare -- parent="yes"\n');
  } finally { await fs.destroy(); }
});
