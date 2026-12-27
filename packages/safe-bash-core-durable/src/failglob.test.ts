import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from 'safe-bash-contracts';
import type { Snapshot } from './machine.js';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash input-unit recovery, including dynamic readers and child scopes.
const fixtures = [
  {"source": "shopt -s failglob; : missing*; record skipped", "status": 1, "stdout": "", "errors": 1},
  {"source": "shopt -s failglob\n: missing*\nrecord next", "status": 0, "stdout": "<next>", "errors": 1},
  {"source": "shopt -s failglob; trap 'record exit \"$?\"' EXIT; : missing*; record skipped", "status": 1, "stdout": "<exit><1>", "errors": 1},
  {"source": "shopt -s failglob\n{ : missing*; record inner; }; record same\nrecord next", "status": 0, "stdout": "<next>", "errors": 1},
  {"source": "shopt -s failglob\nf() { : missing*; record inner; }; f; record same\nrecord next", "status": 0, "stdout": "<next>", "errors": 1},
  {"source": "shopt -s failglob; eval ': missing*; record inner'; record outer", "status": 0, "stdout": "<outer>", "errors": 1},
  {"source": "shopt -s failglob; eval $': missing*\\nrecord inner'; record outer", "status": 0, "stdout": "<inner><outer>", "errors": 1},
  {"source": "shopt -s failglob; (: missing*; record inner); record outer", "status": 0, "stdout": "<outer>", "errors": 1},
  {"source": "shopt -s failglob; : missing* | :; record outer", "status": 0, "stdout": "<outer>", "errors": 1},
  {"source": "shopt -s failglob; x=$(: missing*; record inner); record outer \"$?\" \"$x\"", "status": 0, "stdout": "<outer><1><>", "errors": 1},
  {"source": "shopt -s failglob; if : missing*; then record true; else record false; fi; record outer", "status": 1, "stdout": "", "errors": 1},
  {"source": "shopt -s failglob; : missing* || record fallback; record outer", "status": 1, "stdout": "", "errors": 1},
  {"source": "shopt -s failglob; : >missing*; record outer", "status": 1, "stdout": "", "errors": 1},
  {"source": "shopt -s failglob nullglob; record missing*", "status": 1, "stdout": "", "errors": 1},
  {"source": "set -e; shopt -s failglob\n: missing*\nrecord next", "status": 1, "stdout": "", "errors": 1},
  {"source": "shopt -s failglob; (: missing*\nrecord inside); record outer", "status": 0, "stdout": "<outer>", "errors": 1},
  {"source": "shopt -s failglob; x=$(: missing*\nrecord inside); record outer \"$?\" \"$x\"", "status": 0, "stdout": "<outer><1><>", "errors": 1},
  {"source": "shopt -s failglob; trap \": missing*; record trapafter\" USR1; kill -USR1 $$; record same\nrecord next", "status": 0, "stdout": "<same><next>", "errors": 1},
  {"source": "shopt -s failglob; trap 'record exit \"$?\"' EXIT\n: missing*\nrecord next", "status": 0, "stdout": "<next><exit><0>", "errors": 1},
  {"source": "shopt -s failglob; eval \": missing*\"; record outer \"$?\"", "status": 0, "stdout": "<outer><1>", "errors": 1},
  {"source": "set -e; shopt -s failglob; eval \": missing*\"; record outer", "status": 1, "stdout": "", "errors": 1},
  {"source": "shopt -s failglob; while :; do : missing*; record inside; done; record same\nrecord next", "status": 0, "stdout": "<next>", "errors": 1},
  {"source": "shopt -s failglob; source ./source; record outer \"$?\"", "status": 0, "stdout": "<source-next><1><outer><0>", "errors": 1},
  {"source": "set -e; shopt -s failglob; if source ./source; then record yes; fi; record outer", "status": 0, "stdout": "<source-next><1><yes><outer>", "errors": 1},
  {"source": "set -e; shopt -s failglob; : missing* || record fallback\nrecord next", "status": 1, "stdout": "", "errors": 1},
  {"source": "set -e; shopt -s failglob; if eval \": missing*\"; then record yes; fi; record outer", "status": 0, "stdout": "<outer>", "errors": 1},
  {"source": "shopt -s failglob; trap $': missing*\\nrecord trapnext' USR1; kill -USR1 $$; record outer", "status": 0, "stdout": "<trapnext><outer>", "errors": 1},
  {"source": "shopt -s failglob; trap $': missing*\\nrecord trapnext' EXIT; :", "status": 0, "stdout": "<trapnext>", "errors": 1},
  {"source": "shopt -s failglob; (:; eval $': missing*\\nrecord evalnext'; record child); record outer", "status": 0, "stdout": "<outer>", "errors": 1},
  {"source": "shopt -s failglob; f() { source ./source; record function-next; }; f; record outer", "status": 0, "stdout": "<source-next><1><function-next><outer>", "errors": 1},
  {"source": "set -e; shopt -s failglob; f() { : missing*; record wrong; }; if f; then record yes; fi; record same\nrecord next", "status": 1, "stdout": "", "errors": 1},
  {"source": "set -e; shopt -s failglob; eval $': missing*\\nrecord evalnext' || record fallback; record outer", "status": 0, "stdout": "<evalnext><outer>", "errors": 1},
  {"source": "set -e; shopt -s failglob; f() { eval $': missing*\\nrecord evalnext'; record fn; }; f || record fallback; record outer", "status": 0, "stdout": "<evalnext><fn><outer>", "errors": 1},
  {"source": "set -e; shopt -s failglob; trap $': missing*\\nrecord trapnext' USR1; kill -USR1 $$; record same\nrecord next", "status": 1, "stdout": "", "errors": 1},
  {"source": "shopt -s failglob; (source ./source; record child); record outer", "status": 0, "stdout": "<outer>", "errors": 1},
  {"source": "shopt -s failglob; (trap $': missing*\\nrecord trapnext' EXIT; :); record outer", "status": 0, "stdout": "<outer>", "errors": 1},
  {"source": "shopt -s failglob; trap \": missing*; record wrong\" EXIT; :", "status": 0, "stdout": "", "errors": 1},
  {"source": "shopt -s failglob; : | eval $': missing*\\nrecord evalnext'; record outer \"$?\"", "status": 0, "stdout": "<outer><1>", "errors": 1},
  {"source": "set -e; shopt -s failglob; trap \"exit 7\" EXIT; : missing*", "status": 7, "stdout": "", "errors": 1},
  {"source": "set -e; shopt -s failglob; trap \": missing*\" EXIT; :", "status": 1, "stdout": "", "errors": 1},
  {"source": "shopt -s failglob; for x in missing*; do record wrong; done; record skipped\nrecord next \"$?\"", "status": 0, "stdout": "<next><1>", "errors": 1},
  {"source": "shopt -s failglob; a=(start missing* end); record skipped\nrecord next \"${a[@]}\" \"$?\"", "status": 0, "stdout": "<next><1>", "errors": 1},
  {"source": "shopt -s failglob; declare -a a=(start missing* end); record skipped\nrecord next \"${a[@]}\" \"$?\"", "status": 0, "stdout": "<next><1>", "errors": 1},
  {"source": "shopt -s failglob; f() { local x=local; : missing*; }; x=global; f; record skipped\nrecord next \"$x\" \"$?\"", "status": 0, "stdout": "<next><global><1>", "errors": 1},
  {"source": "shopt -s failglob; ! : missing*; record skipped\nrecord next \"$?\"", "status": 0, "stdout": "<next><1>", "errors": 1},
  {"source": "shopt -s failglob; case yes in yes) : missing*;; esac; record skipped\nrecord next \"$?\"", "status": 0, "stdout": "<next><1>", "errors": 1},
  {"source": "set -o pipefail; shopt -s failglob; : missing* | :; record outer \"$?\"", "status": 0, "stdout": "<outer><1>", "errors": 1},
  {"source": "set -eo pipefail; shopt -s failglob; : missing* | :; record skipped\nrecord next", "status": 1, "stdout": "", "errors": 1},
  {"source": "set -e; shopt -s failglob; : missing* | :; record outer \"$?\"", "status": 0, "stdout": "<outer><0>", "errors": 1},
  {"source": "shopt -s failglob; eval $'f() { : missing*; }; f; record skipped\\nrecord evalnext \"$?\"'; record outer", "status": 0, "stdout": "<evalnext><1><outer>", "errors": 1},
  {"source": "set -e; shopt -s failglob; trap $'eval \": missing*\"\\nrecord trapnext' EXIT; :", "status": 1, "stdout": "", "errors": 1},
  {"source": "shopt -s failglob; trap \": missing*\" EXIT; exit 7", "status": 7, "stdout": "", "errors": 1},
  {"source": "set -e; shopt -s failglob; trap 'eval \": missing*\"; record trapafter' USR1; if kill -USR1 $$; then record yes; fi\nrecord next", "status": 1, "stdout": "", "errors": 1},
  {"source": "set -e; shopt -s failglob; trap 'eval \": missing*\"; record trapafter' USR1; f() { kill -USR1 $$; }; f || record fallback\nrecord next", "status": 1, "stdout": "", "errors": 1},
  {"source": "shopt -s failglob; f() { shopt -u failglob; }; (f; : missing*); : missing*; record skipped\nrecord next", "status": 0, "stdout": "<next>", "errors": 1},
  {"source": "shopt -s failglob; : missing*; record skipped\nrecord next; : missing*; record skipped\nrecord final", "status": 0, "stdout": "<next><final>", "errors": 2},
  {"source": "shopt -s failglob; eval $': missing*\\nrecord evalnext'; record outer; : missing*; record skipped\nrecord next", "status": 0, "stdout": "<evalnext><outer><next>", "errors": 2},
  {"source": "set -e; shopt -s failglob; trap 'eval \": missing*\nrecord evalnext\"; record trapafter' USR1; f() { kill -USR1 $$; }; f || record fallback\nrecord next", "status": 1, "stdout": "", "errors": 1},
];
for (const fixture of fixtures) test('failglob restores input recovery: ' + fixture.source, async () => {
  // The native kill command is represented by the host's signal-delivery API.
  const source = fixture.source.replace('kill -USR1 $$', 'send-signal');
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/source', new TextEncoder().encode(': missing*; record skipped\nrecord source-next "$?"\n'));
  let output = '';
  let execution: DurableExecution;
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { output += context.args.map(value => '<' + value + '>').join(''); return { exitCode: 0 }; } },
    { name: 'send-signal', execute: () => { execution.deliverSignal('USR1'); return { exitCode: 0 }; } },
  ]);
  execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 1200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(output, fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'no match: missing*\n'.repeat(fixture.errors));
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('a saved unmatched result survives signal option changes and new filesystem matches without replaying substitutions', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let calls = 0, reads = 0, changed = false;
  const readdir = fs.readdir.bind(fs);
  fs.readdir = async (...args) => { if (args[3] > 0) reads++; return readdir(...args); };
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { calls++; await context.stdout.write(new TextEncoder().encode('missing')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `shopt -s failglob; trap 'shopt -u failglob' USR1; : $(emit)*; record skipped
record "$?" missing* absent*`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-glob-error') {
        assert.equal(changed, false); assert.equal(event.pattern, 'missing*');
        assert.equal(execution.result.stderr.length, 0);
        await writeFuseFile(fs, '/missing-now', new Uint8Array());
        execution.deliverSignal('USR1'); changed = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(changed, true);
    assert.equal(calls, 1); assert.equal(reads, 3);
    assert.deepEqual(rows, [['1', 'missing-now', 'absent*']]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'no match: missing*\n');
  } finally { await fs.destroy(); }
});

test('failglob unwinds retained redirections and locals before the next input unit', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'emit', execute: async context => {
    await context.stdout.write(new TextEncoder().encode(context.args.join(':') + '\n')); return { exitCode: 0 };
  } }]);
  const source = `shopt -s failglob; x=global; f() { local x=local; emit before; : missing*; emit skipped; }; f >out 2>err; emit skipped
emit "$x" "$?"`;
  let execution = new DurableExecution(source, { fs, commands }), closes = 0;
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(); if (event.kind === 'before-close') closes++;
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(closes, 2); assert.equal(execution.files.size, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'global:1\n');
    assert.equal(execution.result.stderr.length, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'before\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/err')), 'no match: missing*\n');
  } finally { await fs.destroy(); }
});

test('failglob preserves raw pattern bytes and prevents redirection creation', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = Uint8Array.from([...new TextEncoder().encode('shopt -s failglob; : >'), 255, 42]);
  let execution = new DurableExecution(source, { fs, commands }), selected = false;
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-glob-error') { selected = true; assert.deepEqual(event.pattern, [255, 42]); }
      assert.notEqual(event.kind, 'before-redirection');
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(selected, true); assert.equal(execution.result.exitCode, 1);
    assert.deepEqual([...execution.result.stderr], [...new TextEncoder().encode('no match: '), 255, 42, 10]);
  } finally { await fs.destroy(); }
});

test('failglob pipeline recovery drains redirected diagnostics and releases blocked upstream writers', async () => {
  const fs = createMemoryFuseFileSystem();
  let producers = 0, consumers = 0, broken = 0;
  const commands = new CommandRegistry([
    { name: 'produce', execute: async context => {
      producers++;
      try { await context.stdout.write(new Uint8Array(100)); return { exitCode: 0 }; }
      catch (reason) { assert.ok(reason instanceof Error); broken++; return { exitCode: 141 }; }
    } },
    { name: 'copy', execute: async context => {
      consumers++;
      for await (const bytes of context.stdin!) await context.stdout.write(bytes);
      return { exitCode: 0 };
    } },
  ]);
  const source = 'shopt -s failglob; set -o pipefail; produce | : missing*\n{ : absent*; } 2>&1 | copy';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 1200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1);
    assert.equal(producers, 1); assert.equal(consumers, 1); assert.equal(broken, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'no match: absent*\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'no match: missing*\n');
    const state = JSON.parse(execution.snapshot()) as Snapshot;
    assert.deepEqual(state.tasks, {}); assert.deepEqual(state.pipes, {});
  } finally { await fs.destroy(); }
});

test('failglob snapshots reject forged errors and discard destinations before filesystem access', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'shopt -s failglob; f() { : missing*; }; f\n:';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    while ((await execution.step()).kind !== 'before-glob-error') { /* Save the resolved failure. */ }
    const checkpoint = execution.snapshot();
    for (const mutate of [
      (state: Snapshot) => { state.failglob = null as unknown as boolean; },
      (state: Snapshot) => { Object.assign(state.frames.at(-1)!, { failglob: false }); },
      (state: Snapshot) => { Object.assign(state.frames.at(-1)!, { matches: ['found'] }); },
      (state: Snapshot) => { Object.assign(state.frames.at(-1)!, { current: { path: '', index: 0 } }); },
      (state: Snapshot) => { Object.assign(state.frames.at(-1)!, { pending: [{ path: '', index: 0 }] }); },
    ]) {
      const state = JSON.parse(checkpoint) as Snapshot; mutate(state);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
    }
    execution = DurableExecution.restore(source, checkpoint, { fs, commands });
    assert.equal((await execution.step()).kind, 'before-unwind');
    for (const mutate of [
      (frame: Snapshot['frames'][number]) => { Object.assign(frame, { target: 3 }); },
      (frame: Snapshot['frames'][number]) => { Object.assign(frame, { target: -1 }); },
      (frame: Snapshot['frames'][number]) => { Object.assign(frame, { interrupt: null }); },
      (frame: Snapshot['frames'][number]) => { Object.assign(frame, { status: 0 }); },
    ]) {
      const state = JSON.parse(execution.snapshot()) as Snapshot; mutate(state.frames.at(-1)!);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
    }
  } finally { await fs.destroy(); }
});

test('a live run can pause before a glob diagnostic and resume without rechecking matches', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'shopt -s failglob; : missing*';
  const execution = new DurableExecution(source, { fs, commands });
  const reached = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'before-glob-error') { reached.resolve(); return 'pause'; }
  } });
  try {
    await reached.promise; await execution.pause();
    const checkpoint = execution.snapshot(); assert.equal(execution.result.stderr.length, 0);
    await writeFuseFile(fs, '/missing-now', new Uint8Array());
    execution.resume(); assert.equal((await running).exitCode, 1);
    const restored = DurableExecution.restore(source, checkpoint, { fs, commands });
    assert.deepEqual(await restored.run(), execution.result);
  } finally { await fs.destroy(); }
});

test('a forged input discard cannot escape a failing child scope', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'shopt -s failglob; (: missing*)';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    while ((await execution.step()).kind !== 'before-unwind') { /* Save the child exit. */ }
    const state = JSON.parse(execution.snapshot()) as Snapshot;
    const unwind = state.frames.at(-1)!; assert.equal(unwind.kind, 'unwind');
    Object.assign(unwind, { action: 'discard' });
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
  } finally { await fs.destroy(); }
});
