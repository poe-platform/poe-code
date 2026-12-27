import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results; no native shell runs during tests.
const cases = [
  {
    "name": "read in parent",
    "source": "shopt -s lastpipe; printf \"value\\n\" | read -r value; printf \"<%s>\\n\" \"$value\"",
    "stdout": "<value>\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "loop mutations",
    "source": "shopt -s lastpipe; count=0; printf \"a\\nb\\n\" | while IFS= read -r value; do ((count+=1)); done; printf \"%s:%s\\n\" \"$count\" \"$value\"",
    "stdout": "2:\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "function locals",
    "source": "shopt -s lastpipe; value=outer; f() { local value=local; printf \"changed\\n\" | read -r value; printf \"%s\\n\" \"$value\"; }; f; printf \"%s\\n\" \"$value\"",
    "stdout": "changed\nouter\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "status and pipefail",
    "source": "shopt -s lastpipe; set -o pipefail; (exit 7) | { value=changed; :; }; printf \"%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"$value\"; ! (exit 3) | { value=again; :; }; printf \"%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"$value\"",
    "stdout": "7:7 0:changed\n0:3 0:again\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "monitor excludes parent",
    "source": "shopt -s lastpipe; set -m; value=outer; printf \"inner\\n\" | read -r value; printf \"%s\\n\" \"$value\"; set +m; printf \"changed\\n\" | read -r value; printf \"%s\\n\" \"$value\"",
    "stdout": "outer\nchanged\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "background compound and conditional",
    "source": "shopt -s lastpipe; value=outer; { printf \"compound\\n\" | read -r value; printf \"%s\\n\" \"$value\"; } & wait; printf \"conditional\\n\" | read -r value && printf \"%s\\n\" \"$value\" & wait; printf \"%s\\n\" \"$value\"",
    "stdout": "compound\nconditional\nouter\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "stdin restoration",
    "source": "shopt -s lastpipe; { printf \"pipe\\n\" | read -r value; read -r original; printf \"%s:%s\\n\" \"$value\" \"$original\"; } <<< parent",
    "stdout": "pipe:parent\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "return crosses pipeline",
    "source": "shopt -s lastpipe; f() { : | return 7; printf bad; }; f; printf \"%s\\n\" \"$?\"",
    "stdout": "7\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "break and continue cross pipeline",
    "source": "shopt -s lastpipe; for value in a b; do : | { printf \"%s\\n\" \"$value\"; continue; }; printf bad; done; for value in c d; do : | { printf \"%s\\n\" \"$value\"; break; }; printf bad; done; printf done",
    "stdout": "a\nb\nc\ndone",
    "stderr": "",
    "status": 0
  },
  {
    "name": "root exit handler",
    "source": "shopt -s lastpipe; trap 'printf old' EXIT; : | { value=changed; trap 'printf \"exit:%s\\n\" \"$value\"' EXIT; }; printf \"body:%s\\n\" \"$value\"",
    "stdout": "body:changed\nexit:changed\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "nested pipeline and subshell",
    "source": "shopt -s lastpipe; value=outer; (printf \"nested\\n\" | { read -r value; printf \"%s\\n\" \"$value\" | read -r second; }; printf \"%s:%s\\n\" \"$value\" \"$second\"); printf \"%s\\n\" \"$value\"",
    "stdout": "nested:nested\nouter\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "closed stdin",
    "source": "shopt -s lastpipe; exec 0<&-; printf \"changed\\n\" | read -r value; printf \"%s\\n\" \"$value\"",
    "stdout": "changed\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "exec stdin restoration",
    "source": "shopt -s lastpipe; { : | exec 0<<< changed; read -r value; printf \"%s\\n\" \"$value\"; } <<< parent",
    "stdout": "parent\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "errexit in final stage",
    "source": "shopt -s lastpipe; set -e; trap 'printf \"exit:%s\\n\" \"$?\"' EXIT; : | { (exit 7); printf bad; }; printf after",
    "stdout": "exit:7\n",
    "stderr": "",
    "status": 7
  },
  {
    "name": "negation suppresses errexit",
    "source": "shopt -s lastpipe; set -e; ! : | { (exit 7); value=changed; }; printf \"%s:%s\\n\" \"$?\" \"$value\"",
    "stdout": "1:changed\n",
    "stderr": "",
    "status": 0
  }
];

for (const signal of ['TERM', 'KILL'] as const) for (const stage of [0, 1]) test(`lastpipe ${signal} at stage ${stage} admission closes all endpoints`, async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0, sent = false;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = 'shopt -s lastpipe; record | record; record';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!sent && event.kind === 'pipeline-stage-enter' && event.index === stage) { execution.deliverSignal(signal); sent = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(sent, true); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, signal === 'TERM' ? 143 : 137); assert.equal(calls, 0);
    const state = JSON.parse(execution.snapshot());
    assert.deepEqual(state.pipes, {}); assert.deepEqual(state.tasks, {}); assert.deepEqual(state.retainedEndpoints, []);
  } finally { await fs.destroy(); }
});

for (const fixture of cases) for (const restore of [false, true]) {
  test(`lastpipe ${fixture.name}${restore ? ' across every checkpoint' : ''}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const commands = new CommandRegistry([createPrintfCommand()]);
    let execution = new DurableExecution(fixture.source, { commands, fs, limits: { maxPipelineBytes: 2 } });
    try {
      for (let count = 0; count < 1600 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
      }
      assert.equal(execution.executionState, 'finished');
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
      assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
      assert.equal(execution.result.exitCode, fixture.status);
      const state = JSON.parse(execution.snapshot());
      assert.deepEqual(state.tasks, {}); assert.deepEqual(state.pipes, {});
      assert.equal(execution.files.size, 0); assert.equal(execution.invocations.size, 0);
    } finally { await fs.destroy(); }
  });
}

for (const body of ['gate <<< unused', '(gate) <<< unused', '{ gate; } <<< unused']) {
  test(`lastpipe releases an overridden input before launching ${body}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const closed = Promise.withResolvers<void>();
    const commands = new CommandRegistry([
      { name: 'produce', execute: async context => {
        try { for (let index = 0; index < 30; index++) await context.stdout.write(Uint8Array.of(65)); }
        catch (error) { if (!(error instanceof Error) || !('code' in error) || error.code !== 'EPIPE') throw error; closed.resolve(); return { exitCode: 141 }; }
        throw new Error('producer did not receive EPIPE');
      } },
      { name: 'gate', execute: async () => { await closed.promise; return { exitCode: 0 }; } },
    ]);
    const source = 'shopt -s lastpipe; produce | ' + body;
    let execution = new DurableExecution(source, { fs, commands, signal: controller.signal, limits: { maxPipelineBytes: 2 } });
    let checked = false;
    try {
      for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step();
        const state = JSON.parse(execution.snapshot());
        if (event.kind === 'before-invocation' && event.task === undefined && state.frames.at(-1)?.args?.[0] === 'gate') {
          assert.equal(state.pipes.p1.readers, 0, 'overridden input must close before gate awaits the producer'); checked = true;
        }
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, signal: controller.signal, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(checked, true); assert.equal(execution.executionState, 'finished');
      assert.equal(execution.result.exitCode, 0);
      assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
    } finally { closed.resolve(); controller.abort(); await execution.step().catch(() => {}); await fs.destroy(); }
  });
}

for (const restore of [false, true]) test(`lastpipe retains a duplicated input after stdin closes (${restore})`, async () => {
  const source = 'shopt -s lastpipe; printf "value\\n" | { exec 3<&0; exec 0<&-; read -r -u 3 value; exec 3<&-; }; printf "%s\\n" "$value"';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'value\n');
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});

test('lastpipe background descendants retain their copied control context after the parent joins', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const ready = Promise.withResolvers<void>();
  let calls = 0;
  const source = 'shopt -s lastpipe; : | { gate & }; release; wait';
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { calls++; await ready.promise; return { exitCode: 0 }; } },
    { name: 'release', execute: () => { ready.resolve(); return { exitCode: 0 }; } },
  ]);
  let execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, signal: controller.signal, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1);
    assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { ready.resolve(); controller.abort(); await execution.step().catch(() => {}); await fs.destroy(); }
});

test('lastpipe selection survives an option change while the pipeline is paused', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = 'trap "shopt -u lastpipe" USR1; shopt -s lastpipe; printf "kept\\n" | read -r value; printf "%s\\n" "$value"; shopt -q lastpipe';
  let execution = new DurableExecution(source, { fs, commands });
  let sent = false;
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!sent && event.kind === 'pipeline-stage-enter') { execution.deliverSignal('USR1'); sent = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(sent, true);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'kept\n');
    assert.equal(execution.result.exitCode, 1);
  } finally { await fs.destroy(); }
});

test('lastpipe restoration rejects forged stage state before host effects', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'shopt -s lastpipe; : | :';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) {
      await execution.step();
      const state = JSON.parse(execution.snapshot());
      const index = state.frames.findIndex((frame: { kind: string; last?: { phase: string } }) => frame.kind === 'pipeline-join' && frame.last?.phase === 'body');
      if (index < 0) continue;
      const snapshot = execution.snapshot();
      for (const edit of ['option', 'phase', 'stdin', 'status', 'stage', 'extra', 'version']) {
        const candidate = JSON.parse(snapshot), join = candidate.frames[index];
        if (edit === 'option') candidate.lastpipe = 1;
        else if (edit === 'phase') join.last.phase = 'pending';
        else if (edit === 'stdin') join.last.stdin = 'unknown';
        else if (edit === 'status') join.last.status = 0;
        else if (edit === 'stage') join.stages.push({ id: '0', status: null });
        else if (edit === 'extra') join.last.target = 0;
        else candidate.version = 151;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(candidate), { fs, commands }), TypeError, edit);
      }
      const restored = DurableExecution.restore(source, snapshot, { fs, commands });
      assert.equal((await restored.run()).exitCode, 0);
      return;
    }
    assert.fail('final stage was not entered');
  } finally { await fs.destroy(); }
});

for (const transfer of ['return 7', 'break', 'continue', 'exit 7']) for (const restore of [false, true]) {
  test(`lastpipe ${transfer} preserves preceding-stage effects (${restore})`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const rows: string[] = [];
    const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push(context.args[0]!); return { exitCode: 0 }; } }]);
    const pipeline = `{ :; :; :; :; :; :; record producer; } | ${transfer}`;
    const source = `shopt -s lastpipe; ${transfer.startsWith('return') ? `f() { ${pipeline}; record unexpected; }; f` : transfer === 'break' || transfer === 'continue' ? `for value in one; do ${pipeline}; record unexpected; done` : pipeline}`;
    let execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
    try {
      for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, signal: controller.signal, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, ['producer']);
      assert.equal(execution.result.exitCode, transfer.endsWith('7') ? 7 : 0);
      assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
    } finally { controller.abort(); await execution.step().catch(() => {}); await fs.destroy(); }
  });
}

test('lastpipe return lets the caller run while a preceding stage is blocked', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const release = Promise.withResolvers<void>(), rows: string[] = [];
  const source = 'shopt -s lastpipe; f() { { gate; record producer; } | return 7; }; f; release; wait';
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { await release.promise; return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push(context.args[0]!); return { exitCode: 0 }; } },
    { name: 'release', execute: () => { release.resolve(); return { exitCode: 0 }; } },
  ]);
  let execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, signal: controller.signal, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, ['producer']);
    assert.equal(execution.result.exitCode, 0);
  } finally { release.resolve(); controller.abort(); await execution.step().catch(() => {}); await fs.destroy(); }
});

test('two returns from the same pipeline retain distinct preceding-stage owners and local bindings', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const release = Promise.withResolvers<void>(), rows: string[] = [];
  const source = 'shopt -s lastpipe; f() { local label=$1; { gate; record "$label"; } | return 7; }; f one; f two; release';
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { await release.promise; return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push(context.args[0]!); return { exitCode: 0 }; } },
    { name: 'release', execute: () => { release.resolve(); return { exitCode: 0 }; } },
  ]);
  let execution = new DurableExecution(source, { fs, commands, signal: controller.signal, limits: { maxTasks: 2 } });
  let checked = false;
  try {
    for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
      if (!checked && state.detachedPipelines.length === 2) {
        checked = true;
        for (const change of ['owner', 'scope', 'phase', 'stage', 'last', 'extra']) {
          const candidate = JSON.parse(snapshot), entry = candidate.detachedPipelines[0];
          if (change === 'owner') entry.owner = '99';
          else if (change === 'scope') entry.scope = 0;
          else if (change === 'phase') entry.frame.phase = 'start';
          else if (change === 'stage') entry.frame.stages[0].id = candidate.detachedPipelines[1].frame.stages[0].id;
          else if (change === 'last') entry.frame.last.phase = 'body';
          else entry.extra = true;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(candidate), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), TypeError, change);
        }
      }
      execution = DurableExecution.restore(source, snapshot, { fs, commands, signal: controller.signal, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(checked, true);
    assert.deepEqual(rows.sort(), ['one', 'two']);
    assert.deepEqual(JSON.parse(execution.snapshot()).detachedPipelines, []);
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { release.resolve(); controller.abort(); await execution.step().catch(() => {}); await fs.destroy(); }
});
