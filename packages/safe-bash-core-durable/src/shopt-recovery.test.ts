import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

for (const enabled of [false, true]) for (const scope of ['subshell', 'substitution', 'subshell-exit', 'substitution-exit', 'pipeline', 'background'] as const)
  for (const restore of [false, true]) test(`promptvars remains in its child scope: ${scope}, enabled=${enabled}, restore=${restore}`, async () => {
    const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
    const commands = new CommandRegistry([{ name: 'record', execute(context) { rows.push([...context.args]); return { exitCode: 0 }; } }]);
    const change = `shopt -${enabled ? 'u' : 's'} promptvars`;
    const body = scope === 'subshell' ? `(${change})` : scope === 'substitution' ? `capture=$(${change})` :
      scope === 'subshell-exit' ? `(${change}; exit 7)` : scope === 'substitution-exit' ? `capture=$(${change}; exit 7)` :
        scope === 'pipeline' ? `${change} | :` : `${change} & wait`;
    const source = `shopt -${enabled ? 's' : 'u'} promptvars; text='$name'; name=value; ${body}; shopt -q promptvars; record "$?" "\${text@P}"`;
    try {
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.deepEqual(rows, [[enabled ? '0' : '1', enabled ? 'value' : '$name']]);
      assert.equal(JSON.parse(execution.snapshot()).promptvars, enabled);
    } finally { await fs.destroy(); }
  });

test('pending shell-option changes survive signals while completed regex captures keep their result', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `trap 'shopt -u nocasematch' USR1; shopt -s nocasematch;
    [[ ab =~ (A)(B) ]]; record "$?" "\${BASH_REMATCH[@]}"; shopt -q nocasematch; record "$?"`;
  let execution = new DurableExecution(source, { fs, commands }), setting = false, captures = false;
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!setting && event.kind === 'before-shell-option' && event.action === 'set') { setting = true; execution.deliverSignal('USR1'); }
      if (!captures && event.kind === 'before-regex-captures') { captures = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(setting && captures);
    assert.deepEqual(rows, [['0', 'ab', 'a', 'b'], ['1']]);
  } finally { await fs.destroy(); }
});

test('shell-option listing resumes through bounded pipe writes and early reader closure', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `shopt -p nocasematch | while IFS= read -r line; do record "$line"; done;
    shopt -so pipefail; shopt -p nocasematch | read -n 1 byte`;
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 700 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 141);
    assert.deepEqual(rows, [['shopt -u nocasematch']]);
  } finally { await fs.destroy(); }
});

test('shell-option snapshots reject forged actions, names, cursor and inherited option types', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'shopt -s nocasematch';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    while ((await execution.step()).kind !== 'before-shell-option') { /* Select before changing the option. */ }
    const snapshot = execution.snapshot();
    for (const mutate of [
      (state: Snapshot) => { state.nocasematch = 1 as unknown as boolean; },
      (state: Snapshot) => { const frame = state.frames.at(-1)!; if (frame.kind === 'shopt') frame.options.change = false; },
      (state: Snapshot) => { const frame = state.frames.at(-1)!; if (frame.kind === 'shopt') frame.options.names[0] = 'errexit'; },
      (state: Snapshot) => { const frame = state.frames.at(-1)!; if (frame.kind === 'shopt') frame.index = 1; },
      (state: Snapshot) => { const frame = state.frames.at(-1)!; if (frame.kind === 'shopt') frame.options.setOptions = true; },
      (state: Snapshot) => { const frame = state.frames.at(-1)!; if (frame.kind === 'shopt') frame.phase = 'finish'; },
    ]) {
      const state = JSON.parse(snapshot) as Snapshot; mutate(state);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
    }
    const state = JSON.parse(snapshot) as Snapshot;
    const limited = DurableExecution.restore(source, snapshot, { fs, commands, limits: { maxPatternSteps: state.patternSteps } });
    await assert.rejects(limited.step(), /work limit/);
    assert.equal(limited.executionState, 'failed');
  } finally { await fs.destroy(); }
});

test('shopt filters supported option listings without changing values and rejects invalid flags', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const fixtures = [
    { source: 'shopt -s', output: 'globskipdots   \ton\npatsub_replacement\ton\npromptvars     \ton\n', status: 0 },
    { source: 'shopt -pu', output: 'shopt -u assoc_expand_once\nshopt -u dotglob\nshopt -u execfail\nshopt -u expand_aliases\nshopt -u extdebug\nshopt -u extglob\nshopt -u failglob\nshopt -u globstar\nshopt -u inherit_errexit\nshopt -u lastpipe\nshopt -u localvar_inherit\nshopt -u localvar_unset\nshopt -u nocaseglob\nshopt -u nocasematch\nshopt -u noexpand_translation\nshopt -u nullglob\nshopt -u varredir_close\n', status: 0 },
    { source: 'shopt -s nocasematch; shopt -ps', output: 'shopt -s globskipdots\nshopt -s nocasematch\nshopt -s patsub_replacement\nshopt -s promptvars\n', status: 0 },
    { source: 'shopt -q', output: '', status: 0 },
    { source: 'shopt -z', output: '', status: 2, diagnostic: 'invalid option' },
    { source: 'shopt -- +s nocasematch', output: 'nocasematch    \toff\n', status: 1, diagnostic: 'invalid shell option name' },
    { source: 'shopt -p nocasematch >&-', output: '', status: 1, diagnostic: 'write error' },
  ];
  try {
    for (const fixture of fixtures) {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output);
      if (fixture.diagnostic) assert.ok(new TextDecoder().decode(execution.result.stderr).includes(fixture.diagnostic));
      else assert.equal(execution.result.stderr.length, 0);
    }
  } finally { await fs.destroy(); }
});

test('listing cursor survives a signal changing a later repeated option', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `shopt -s nocasematch; trap 'shopt -u nocasematch' USR1; shopt -p nocasematch nocasematch`;
  let execution = new DurableExecution(source, { fs, commands }), queries = 0;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-shell-option' && event.action === 'query' && ++queries === 2) execution.deliverSignal('USR1');
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(queries, 2);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'shopt -s nocasematch\nshopt -u nocasematch\n');
    assert.equal(execution.result.exitCode, 1);
  } finally { await fs.destroy(); }
});

test('a live run pauses before applying its selected shell option and resumes from that checkpoint', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'shopt -s nocasematch; [[ a == A ]]';
  const execution = new DurableExecution(source, { fs, commands });
  let reached!: () => void;
  const boundary = new Promise<void>(resolve => { reached = resolve; });
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'before-shell-option') { reached(); return 'pause'; }
  } });
  try {
    await boundary; await execution.pause();
    const checkpoint = execution.snapshot();
    assert.equal(JSON.parse(checkpoint).nocasematch, false);
    execution.resume(); assert.equal((await running).exitCode, 0);
    const restored = DurableExecution.restore(source, checkpoint, { fs, commands });
    assert.equal((await restored.run()).exitCode, 0);
    assert.equal(JSON.parse(restored.snapshot()).nocasematch, true);
  } finally { await fs.destroy(); }
});
