import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

for (const [body, expectedCalls, releases] of [
  ['cat < <(printf payload)', 1, 1],
  ['cat > >(cat) <<<payload', 2, 1],
  ['cat < <(printf payload) > >(cat)', 2, 2],
  ['cat < <(cat < <(printf payload))', 2, 2],
] as const)
  for (const restore of [false, true]) test(`monitored process redirection: ${body}, restore=${restore}`, async () => {
    const fs = createMemoryFuseFileSystem(); let calls = 0;
    const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', async execute(context) {
      calls++; for await (const chunk of context.stdin) await context.stdout.write(chunk); return { exitCode: 0 };
    } }]);
    const source = `set -m; ${body}; wait`;
    try {
      let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
      const events: string[] = [];
      for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step(); events.push(event.kind);
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.equal(new TextDecoder().decode(execution.result.stdout), body.includes('<<<') ? 'payload\n' : 'payload');
      assert.equal(new TextDecoder().decode(execution.result.stderr), '');
      assert.equal(calls, expectedCalls);
      assert.equal(events.filter(event => event === 'before-process-release').length, releases);
      assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {}); assert.equal(execution.files.size, 0);
    } finally { await fs.destroy(); }
  });

for (const failure of ['<&99', '<<<"$missing"']) for (const restore of [false, true])
  test(`monitored redirection failure releases process endpoints: ${failure}, restore=${restore}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', execute() { assert.fail('failed redirect invoked command'); } }]);
    const source = `set -mu; cat < <(printf payload) ${failure}; printf 'status:%s\n' "$?"; wait`;
    try {
      let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
      let releases = 0;
      for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step(); if (event.kind === 'before-process-release') releases++;
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.equal(new TextDecoder().decode(execution.result.stdout), `status:${failure === '<&99' ? 1 : 127}\n`);
      assert.equal(releases, 1); assert.ok(execution.result.stderr.length);
      assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
    } finally { await fs.destroy(); }
  });

test('monitored process checkpoints reject forged endpoint ownership', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', async execute(context) {
    for await (const chunk of context.stdin) await context.stdout.write(chunk); return { exitCode: 0 };
  } }]);
  const source = 'set -m; cat < <(printf payload); wait';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let owner: string | undefined;
    for (let count = 0; count < 200; count++) {
      const event = await execution.step();
      if (event.kind === 'process-substitution-started') { owner = event.task; break; }
    }
    assert.ok(owner && owner !== '0');
    const snapshot = execution.snapshot();
    for (const mode of ['duplicate', 'inherited', 'phase', 'kind']) {
      const state = JSON.parse(snapshot) as Snapshot, task = state.tasks[owner]!;
      const frame = task.frames[task.scope]!;
      assert.ok(frame.kind === 'background' && frame.processes?.length);
      if (mode === 'duplicate') frame.processes.push(structuredClone(frame.processes[0]!));
      else if (mode === 'phase') frame.phase = 'leave';
      else if (mode === 'kind') delete frame.foreground;
      else {
        const inherited = task.frames.slice(0, task.scope).find(entry => entry.kind === 'and-or');
        assert.ok(inherited?.kind === 'and-or'); inherited.processes = frame.processes; delete frame.processes;
      }
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
    }
    execution = DurableExecution.restore(source, snapshot, { fs, commands });
    assert.equal((await execution.run()).exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'payload');
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});

for (const signal of ['STOP', 'TERM', 'KILL'] as const)
  test(`monitored process endpoints survive job signals and restore: ${signal}`, async () => {
    const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>(); let calls = 0, sent = false;
    const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', async execute(context) {
      calls++;
      context.signal!.addEventListener('abort', () => release.resolve(), { once: true });
      await release.promise;
      if (!context.signal!.aborted) for await (const chunk of context.stdin) await context.stdout.write(chunk);
      return { exitCode: 0 };
    } }]);
    const source = 'set -m; cat < <(printf payload); fg; wait';
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
    try {
      for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step();
        if (!sent && calls === 1) {
          sent = true; execution.deliverSignal(signal, signal === 'STOP' ? event.task : '0');
        }
        if (event.kind === 'foreground-enter') release.resolve();
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
      }
      assert.equal(sent, true); assert.equal(execution.executionState, 'finished');
      assert.equal(calls, 1);
      assert.equal(execution.result.exitCode, signal === 'STOP' ? 0 : signal === 'TERM' ? 143 : 137);
      assert.equal(new TextDecoder().decode(execution.result.stdout), signal === 'STOP' ? 'cat < <(printf payload)\npayload' : '');
      assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
    } finally { release.resolve(); await fs.destroy(); }
  });
