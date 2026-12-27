import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

test('bare declarations print initialized variables and functions after restoration at every event', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `declare unset; declare -a unassigned; a=one; b='space value'; c=; d=$'\\377'; items=([2]=two); f() { :; }; f=value; declare +x`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), "BASHPID=2\nBASH_ARGC=([0]=\"0\")\nBASH_ARGV=()\nBASH_ARGV0=safe-bash-core-durable\nBASH_COMMAND='declare +x'\nBASH_LINENO=()\nBASH_SOURCE=()\nBASH_SUBSHELL=0\nLINENO=1\nOPTERR=1\nOPTIND=1\nPIPESTATUS=([0]=\"0\")\nPPID=1\nSECONDS=0\na=one\nb='space value'\nc=\nd=$'\\377'\nf=value\nitems=([2]=\"two\")\nf () \n{ \n    :\n}\n");
  } finally { await fs.destroy(); }
});

test('function listings preserve sourced definitions, here-documents and definition redirects without running them', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  await writeFuseFile(fs, '/definitions', new TextEncoder().encode(`f() { while IFS= read -r line; do record "$line"; done <<'END'
literal $value
END
} >/target`));
  await writeFuseFile(fs, '/target', new TextEncoder().encode('retained'));
  const source = 'source /definitions; saved=$(declare -f f); unset -f f; eval "$saved"; declare -F f';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 700 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows, []); assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/target')), 'retained');
    const saved = JSON.parse(execution.snapshot()).variables.saved as string;
    let called = new DurableExecution(saved + '; f', { fs, commands });
    for (let count = 0; count < 600 && called.executionState !== 'finished'; count++) {
      await called.step(); called = DurableExecution.restore(saved + '; f', called.snapshot(), { fs, commands, files: called.files, fileOpenings: called.fileOpenings, predicateChecks: called.predicateChecks, directoryChecks: called.directoryChecks, descriptorResolutions: called.descriptorResolutions, globStats: called.globStats, directoryOpenings: called.directoryOpenings, invocations: called.invocations });
    }
    assert.equal(called.executionState, 'finished'); assert.equal(called.result.exitCode, 0);
    assert.deepEqual(rows, [['literal $value']]);
  } finally { await fs.destroy(); }
});

test('signals may redefine a selected function before its listing boundary while output resumes once', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `f() { : old; }; trap 'f() { : new; }' USR1; declare -f f`;
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'before-declaration-list') { execution.deliverSignal('USR1'); signalled = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'f () \n{ \n    : new\n}\n');
  } finally { await fs.destroy(); }
});

test('listing snapshots bind names and output formats to options and retain work budgets', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'f() { :; }; declare -f f';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let snapshot = '';
    for (let count = 0; count < 100; count++) {
      if ((await execution.step()).kind === 'before-declaration-list') { snapshot = execution.snapshot(); break; }
    }
    assert.ok(snapshot);
    for (const mutation of ['mode', 'name', 'format', 'record', 'cursor', 'version']) {
      const state = JSON.parse(snapshot), frame = state.frames.at(-1);
      if (mutation === 'mode') frame.functionMode = 'names';
      if (mutation === 'name') frame.names[0].name = 'forged';
      if (mutation === 'format') frame.names[0].format = 'declaration';
      if (mutation === 'record') frame.names[0] = 'f';
      if (mutation === 'cursor') frame.index = 1;
      if (mutation === 'version') state.version = 73;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, limits: { maxPatternSteps: JSON.parse(snapshot).patternSteps } });
    await assert.rejects(restored.step(), /Pattern work limit/);
    assert.equal(restored.result.stdout.length, 0);
  } finally { await fs.destroy(); }
});

test('function selections preserve explicit order, missing status and name-only forms across checkpoints', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const fixtures = [
    { command: 'declare -f g f missing', output: 'g () \n{ \n    : arg\n}\nf () \n{ \n    :\n}\n', status: 1 },
    { command: 'declare -F g f missing', output: 'g\nf\n', status: 1 },
    { command: 'declare -Fp g f', output: 'declare -f g\ndeclare -f f\n', status: 0 },
    { command: 'typeset -F', output: 'declare -f f\ndeclare -f g\n', status: 0 },
    { command: 'declare -f', output: 'f () \n{ \n    :\n}\ng () \n{ \n    : arg\n}\n', status: 0 },
  ];
  try {
    for (const fixture of fixtures) {
      const source = 'f() { :; }; g() { : arg; }; ' + fixture.command;
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output);
      assert.equal(execution.result.stderr.length, 0);
    }
  } finally { await fs.destroy(); }
});

test('printed function definitions can be evaluated after a streaming listing without executing their bodies', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `f() { for x in one 'space value'; do record "$x"; done; }; text=$(declare -f f); unset -f f;
    eval "$text"; declare -f f | while IFS= read -r line; do :; done; f`;
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 3 } });
  try {
    for (let count = 0; count < 2000 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows, [['one'], ['space value']]);
  } finally { await fs.destroy(); }
});
