import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

for (const lastpipe of [false, true]) for (const body of ['( trap "record inner" EXIT; gate; ); record after', 'record "$(trap "record inner" EXIT; gate)"', '( trap "gate; record inner" EXIT; exit 7; ); record after']) test(`TERM cancellation recovers across a nested pipeline scope (lastpipe=${lastpipe}): ` + body, async () => {
  const fs = createMemoryFuseFileSystem(), stops: (() => void)[] = [], records: string[] = [];
  let calls = 0, aborted = 0, terminated = false, validated = false;
  const commands = new CommandRegistry([
    { name: 'gate', execute: async context => {
      calls++; const done = Promise.withResolvers<void>(); stops.push(done.resolve);
      context.signal!.addEventListener('abort', () => { aborted++; done.resolve(); }, { once: true });
      await done.promise; return { exitCode: 0 };
    } },
    { name: 'record', execute: context => { records.push(context.args.join(':')); return { exitCode: 0 }; } },
  ]);
  const source = `${lastpipe ? 'shopt -s lastpipe; ' : ''}trap 'record root "$?"' EXIT; { trap 'record stage "$?"' EXIT; ${body.replace('"record inner"', `'record inner "$?"'`)}; } | gate; record after`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!terminated && event.kind === 'command-started' && calls === 2) { execution.deliverSignal('TERM', '0'); terminated = true; }
      const saved = JSON.parse(execution.snapshot()) as Snapshot;
      const child = Object.entries(saved.tasks).find(([, task]) => task.frames.some(frame => frame.kind === 'subshell' || frame.kind === 'substitution') && task.frames.at(-1)?.kind === 'unwind');
      if (!validated && child && saved.frames.some(frame => frame.kind === 'pipeline-join' && frame.cancelling)) {
        for (const mutation of ['owner', 'target', 'source']) {
          const invalid = structuredClone(saved), task = invalid.tasks[child[0]]!;
          if (mutation === 'owner') delete (invalid.frames.find(frame => frame.kind === 'pipeline-join')!).cancelling;
          else Object.assign(task.frames.at(-1)!, mutation === 'target' ? { target: 0 } : { script: 0 });
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid/);
        }
        validated = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(terminated, true); assert.equal(validated, true); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 143);
    assert.equal(calls, 2); assert.equal(aborted, 2); assert.deepEqual(records.sort(), body.includes('exit 7') ? ['root:143', 'stage:143'] : ['inner:143', 'root:143', 'stage:143']);
    assert.equal(execution.result.stderr.length, 0);
  } finally { for (const stop of stops) stop(); await fs.destroy(); }
});
