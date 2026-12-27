import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { openFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash behavior. Reference processes are never run by the test suite.
const cases = [
  {"source": "function % { printf function; }; '%'; printf '<%s>' \"$?\"", "status": 0, "stdout": "<1>", "stderr": "fg: no job control\n"},
  {"source": "function %x { printf function; }; '%x' arg; printf '<%s>' \"$?\"", "status": 0, "stdout": "<1>", "stderr": "fg: no job control\n"},
  {"source": "function %x { printf function; }; command '%x'; printf '<%s>' \"$?\"", "status": 0, "stdout": "<1>", "stderr": "fg: no job control\n"},
  {"source": "function %x { printf function; }; enable -n fg; '%x'; printf '<%s>' \"$?\"", "status": 0, "stdout": "<1>", "stderr": "fg: no job control\n"},
  {"source": "function %x { printf function; }; builtin '%x'; printf '<%s>' \"$?\"", "status": 0, "stdout": "<1>", "stderr": "builtin: %x: not a shell builtin\n"},
  {"source": "function %x { printf function; }; type -t '%x'; command -v '%x'", "status": 0, "stdout": "function\n%x\n", "stderr": ""},
  {"source": "function fg { printf function; }; '%x'; printf '<%s>' \"$?\"", "status": 0, "stdout": "<1>", "stderr": "fg: no job control\n"},
  {"source": "'%x' & wait; printf '<%s>' \"$?\"", "status": 0, "stdout": "<0>", "stderr": "%x: command not found\n"},
  {"source": "function %x { printf function >&2; }; '%x' & wait", "status": 0, "stdout": "", "stderr": "function"},
  {"source": "function %x { printf function >&2; }; '%x' && : & wait", "status": 0, "stdout": "", "stderr": "fg: no job control\n"},
  {"source": "function %x { printf function >&2; }; { '%x'; } & wait", "status": 0, "stdout": "", "stderr": "fg: no job control\n"},
  {"source": "function %x { printf function >&2; }; ('%x') & wait", "status": 0, "stdout": "", "stderr": "fg: no job control\n"},
  {"source": "function %x { printf function >&2; }; '%x' | : & wait", "status": 0, "stdout": "", "stderr": "function"},
  {"source": "function %x { printf function >&2; }; f(){ '%x'; }; f & wait", "status": 0, "stdout": "", "stderr": "fg: no job control\n"},
  {"source": "function %x { printf function >&2; }; '%x' | :", "status": 0, "stdout": "", "stderr": "function"},
  {"source": "function %x { printf function >&2; }; command '%x' & wait", "status": 0, "stdout": "", "stderr": "%x: command not found\n"},
  {"source": "function %x { printf function >&2; }; printf '%s' \"$(%x)\"", "status": 0, "stdout": "", "stderr": "fg: no job control\n"},
  {"source": "function %x { printf function >&2; }; cat <(%x)", "status": 0, "stdout": "", "stderr": "fg: no job control\n"},
  {"source": "function %x { printf function >&2; }; cat <({ %x; })", "status": 0, "stdout": "", "stderr": "fg: no job control\n"},
  {"source": "function %x { printf function >&2; }; coproc %x; wait", "status": 0, "stdout": "", "stderr": "fg: no job control\n"},
  {"source": "function %x { printf function >&2; }; coproc { %x; }; wait", "status": 0, "stdout": "", "stderr": "fg: no job control\n"},
  {"source": "function %x { printf function >&2; }; ! %x & wait", "status": 0, "stdout": "", "stderr": "bg: no job control\n"},
  {"source": "function %x { printf function >&2; }; set -m; shopt -s lastpipe; : | %x", "status": 0, "stdout": "", "stderr": "function"},
  {"source": "function %x { printf function >&2; }; shopt -s lastpipe; : | %x", "status": 1, "stdout": "", "stderr": "fg: no job control\n"},
  {"source": "function %x { printf function >&2; }; %x | :", "status": 0, "stdout": "", "stderr": "function"},
  {"source": "function %x { printf function >&2; }; f(){ %x; }; f | :", "status": 0, "stdout": "", "stderr": "fg: no job control\n"},
  {"source": "function %x { printf function; }; ! '%x'; printf '<%s>' \"$?\"", "status": 0, "stdout": "<0>", "stderr": "fg: no job control\n"},
  {"source": "function %x { printf function; }; ! command '%x' & wait", "status": 0, "stdout": "", "stderr": "%x: command not found\n"},
  {"source": "function %x { printf function; }; ! builtin '%x' & wait", "status": 0, "stdout": "", "stderr": "builtin: %x: not a shell builtin\n"},
  {"source": [102, 117, 110, 99, 116, 105, 111, 110, 32, 37, 255, 32, 123, 32, 112, 114, 105, 110, 116, 102, 32, 98, 97, 100, 59, 32, 125, 59, 32, 39, 37, 255, 39, 59, 32, 112, 114, 105, 110, 116, 102, 32, 39, 60, 37, 115, 62, 39, 32, 34, 36, 63, 34], "status": 0, "stdout": "<1>", "stderr": "fg: no job control\n"},
  {"source": [102, 117, 110, 99, 116, 105, 111, 110, 32, 37, 255, 32, 123, 32, 112, 114, 105, 110, 116, 102, 32, 98, 97, 100, 59, 32, 125, 59, 32, 99, 111, 109, 109, 97, 110, 100, 32, 39, 37, 255, 39, 59, 32, 112, 114, 105, 110, 116, 102, 32, 39, 60, 37, 115, 62, 39, 32, 34, 36, 63, 34], "status": 0, "stdout": "<1>", "stderr": "fg: no job control\n"}
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`job shorthand ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', execute: async context => {
    if (!context.args.length) for await (const chunk of context.stdin) await context.stdout.write(chunk);
    for (const path of context.args) {
      const file = await openFuseFile(context.fs, path, { flag: 'r' });
      try {
        for (;;) {
          const chunk = await context.fs.read(file.ino, file.fh, 0n, 1);
          if (!chunk.length) break;
          await context.stdout.write(chunk);
        }
      } finally { await file.release(); }
    }
    return { exitCode: 0 };
  } }]);
  const source = typeof fixture.source === 'string' ? fixture.source : Uint8Array.from(fixture.source);
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 1000; count++) {
      const event = await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});

for (const wrapper of ['', 'command ', 'command command ', 'builtin command ']) test(`foreground shorthand ignores function and builtin shadowing: ${wrapper}`, async () => {
  const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>(), controller = new AbortController();
  let calls = 0, entered = 0, left = 0, selected = 0;
  const commands = new CommandRegistry([
    { name: 'child', execute: async () => { calls++; await release.promise; return { exitCode: 7 }; } },
    { name: 'bad', execute: () => { assert.fail('job shorthand called a shadowing function'); } },
  ]);
  const source = `function %1 { bad; }; function fg { bad; }; enable -n fg; set -m; child & last=$!; ${wrapper}'%1' ignored; status=$?; wait "$last"; waited=$?`;
  let execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  try {
    for (let count = 0; count < 700; count++) {
      const event = await execution.step();
      if (event.kind === 'before-fg') selected++;
      if (event.kind === 'foreground-enter') { entered++; release.resolve(); }
      if (event.kind === 'foreground-leave') left++;
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, signal: controller.signal, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1);
    assert.equal(selected, 1); assert.equal(entered, 1); assert.equal(left, 1);
    const state = JSON.parse(execution.snapshot());
    assert.equal(state.variables.status, '7'); assert.equal(state.variables.waited, '127');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'child\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), "wait: pid 3 is not a child of this shell\n");
  } finally { release.resolve(); controller.abort(); await fs.destroy(); }
});

for (const pipeline of [false, true]) test(`direct job shorthand preserves asynchronous execution: monitor=true, pipeline=${pipeline}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'function %x { declare -p marker; }; marker=child; set -m; ! ' + (pipeline ? '%x | read -r value' : '%x') + ' & wait';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  let shorthand = 0;
  try {
    for (let count = 0; count < 700; count++) {
      const event = await execution.step();
      if (event.kind === 'before-fg' || event.kind === 'before-bg') shorthand++;
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(shorthand, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), pipeline ? '' : 'declare -- marker="child"\n');
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('a paused foreground shorthand can restore its job without replaying the pending host command', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reached = Promise.withResolvers<void>();
  let calls = 0, recoveries = 0, admitted = false;
  const commands = new CommandRegistry([{ name: 'child', execute: async context => {
    calls++; assert.equal(calls, 1);
    await new Promise<void>((_resolve, reject) => {
      if (context.signal.aborted) reject(context.signal.reason);
      else context.signal.addEventListener('abort', () => reject(context.signal.reason), { once: true });
    });
    return { exitCode: 9 };
  } }]);
  const source = 'set -m; child & %1; status=$?';
  const execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  const running = execution.run({ onBoundary: event => {
    admitted ||= event.kind === 'before-fg';
    if (admitted && calls === 1) { reached.resolve(); return 'pause'; }
  } });
  running.catch(error => reached.reject(error));
  try {
    await reached.promise; await execution.pause();
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
    const task = Object.values(state.tasks) as { frames: { invocation?: { id: string; started: boolean } }[] }[];
    const invocation = task.flatMap(entry => entry.frames).find(entry => entry.invocation?.started)?.invocation;
    assert.ok(invocation); assert.equal(calls, 1);
    controller.abort(); await assert.rejects(running);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, recoveries: new Map([[invocation.id, async (_context, pending) => {
      recoveries++; assert.equal(pending.length, 0); return { exitCode: 9 };
    }]]) });
    assert.equal((await restored.run()).exitCode, 0); assert.equal(calls, 1); assert.equal(recoveries, 1);
    assert.equal(JSON.parse(restored.snapshot()).variables.status, '9');
    assert.equal(new TextDecoder().decode(restored.result.stdout), 'child\n');
    assert.equal(restored.result.stderr.length, 0);
  } finally { controller.abort(); await running.catch(() => {}); await fs.destroy(); }
});

test('a signal can finish the selected job before shorthand selection without replaying it', async () => {
  const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>();
  let calls = 0, delivered = false;
  const commands = new CommandRegistry([{ name: 'child', execute: async () => { calls++; await release.promise; return { exitCode: 7 }; } }]);
  const source = 'set -m; trap \'wait "$last"; stamp=signal\' USR1; child & last=$!; %1; status=$?';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 700; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'before-fg') { delivered = true; execution.deliverSignal('USR1'); release.resolve(); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(delivered); assert.equal(calls, 1);
    const state = JSON.parse(execution.snapshot()); assert.equal(state.variables.stamp, 'signal'); assert.equal(state.variables.status, '1');
    assert.equal(execution.result.stdout.length, 0);
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'fg: job has terminated\n');
  } finally { release.resolve(); await fs.destroy(); }
});

test('shorthand checkpoints reject malformed selectors, phases, job ownership and old versions', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'set -m; : & %1';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-fg') break;
    const snapshot = execution.snapshot();
    assert.equal(JSON.parse(snapshot).frames.at(-1).kind, 'fg');
    for (const mutation of ['args', 'phase', 'selected', 'resume', 'version']) {
      const state = JSON.parse(snapshot), frame = state.frames.at(-1);
      if (mutation === 'args') frame.args = [[37, 49]];
      if (mutation === 'phase') frame.phase = 'invoke';
      if (mutation === 'selected') { frame.phase = 'wait'; frame.selected = '999'; frame.index = 1; }
      if (mutation === 'resume') frame.resume = true;
      if (mutation === 'version') state.version--;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
  } finally { await fs.destroy(); }
});
