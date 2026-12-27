import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

const cases = [
  { source: 'f(){ echo wrong; }; command f', status: 127, error: 'f: command not found' },
  { source: 'echo(){ :; }; command echo one; builtin echo two', output: 'one\ntwo\n' },
  { source: 'command(){ echo override; }; command echo wrong; builtin command echo yes', output: 'override\nyes\n' },
  { source: 'builtin(){ echo override; }; builtin echo wrong; command builtin echo yes', output: 'override\nyes\n' },
  { source: 'command builtin command builtin echo yes', output: 'yes\n' },
  { source: 'command -- echo yes; builtin -- echo next', output: 'yes\nnext\n' },
  { source: 'command -p echo yes', output: 'yes\n' },
  { source: 'builtin absent', status: 1, error: 'builtin: absent: not a shell builtin' },
  { source: 'builtin record nope', status: 1, error: 'not a shell builtin' },
  { source: 'command -z echo', status: 2, error: 'invalid option' },
  { source: 'builtin -z echo', status: 2, error: 'invalid option' },
  { source: 'type -z echo', status: 2, error: 'invalid option' },
  { source: 'command; builtin; type; command -v' },
  { source: 'x=old; x=temp command :; x=temp builtin :; echo "$x"', output: 'old\n' },
  { source: 'x="a b"; command export y=$x; echo "$y"', output: 'a\n' },
  { source: 'x="a b"; builtin export y=$x; echo "$y"', output: 'a\n' },
  { source: 'f(){ builtin local x=local; echo "$x"; builtin return 7; echo wrong; }; x=outer; f; echo "$? $x"', output: 'local\n7 outer\n' },
  { source: 'for x in a b; do command echo "$x"; builtin break; done', output: 'a\n' },
  { source: 'builtin eval "command echo eval"', output: 'eval\n' },
  { source: 'builtin umask 077; command umask', output: '0077\n' },
  { source: 'command exec echo replaced; echo wrong', output: 'replaced\n' },
  { source: 'exec(){ echo wrong; }; builtin exec echo replaced; echo wrong', output: 'replaced\n' },
  { source: '! command false; echo "$?"; command false || echo recovered', output: '0\nrecovered\n' },
  { source: 'set -e; command false; echo wrong', status: 1 },
  { source: 'command -v echo missing', output: 'echo\n' },
  { source: 'command -v missing echo', output: 'echo\n' },
  { source: 'command -v missing', status: 1 },
  { source: 'command -V echo missing', output: 'echo is a shell builtin\n', error: 'command: missing: not found' },
  { source: 'command -vV echo; command -Vv echo', output: 'echo is a shell builtin\necho\n' },
  { source: 'type -t echo missing', output: 'builtin\n', status: 1 },
  { source: 'type -p echo; type -tp echo; type -pt echo', output: 'builtin\n' },
  { source: 'f(){ :; }; type f; command -V f', output: 'f is a function\nf () \n{ \n    :\n}\nf is a function\nf () \n{ \n    :\n}\n' },
  { source: 'echo(){ :; }; type -a echo; type -f echo', output: 'echo is a function\necho () \n{ \n    :\n}\necho is a shell builtin\necho is a shell builtin\n' },
  { source: 'type if for while until case function "[[" "{" "!"', output: 'if is a shell keyword\nfor is a shell keyword\nwhile is a shell keyword\nuntil is a shell keyword\ncase is a shell keyword\nfunction is a shell keyword\n[[ is a shell keyword\n{ is a shell keyword\n! is a shell keyword\n' },
  { source: 'command -v record; type -t record; type -P record; type -p record; type record', output: 'record\nfile\nrecord\nrecord\nrecord is record\n' },
  { source: 'record(){ :; }; type -t record; type -P record; type -ap record', output: 'function\nrecord\nrecord\n' },
  { source: 'type -P echo', status: 1 },
  { source: 'type -ap echo; echo "$?"; type -ap if; echo "$?"; f(){ :; }; type -ap f; echo "$?"', output: '0\n0\n0\n' },
  { source: 'type -ap echo missing', status: 1 },
  { source: 'type -apP echo', status: 1 },
  { source: 'type -Pt record; type -tP record; type -Pp record; type -aP record', output: 'file\nrecord\nrecord\nrecord\n' },
  { source: 'type -p missing echo; echo "$?"', output: '1\n' },
  { source: 'type -t -- -', status: 1 },
  { source: 'type - if', output: 'if is a shell keyword\n', status: 1, error: 'type: -: not found' },
  { source: 'builtin - echo yes', status: 1, error: 'builtin: -: not a shell builtin' },
  { source: 'command - echo yes', status: 127, error: '-: command not found' },
  { source: 'builtin command -v builtin', output: 'builtin\n' },
  { source: 'type -a missing echo', output: 'echo is a shell builtin\n', status: 1, error: 'type: missing: not found' },
  { source: 'type -t missing; echo "$?"', output: '1\n' },
  { source: 'type echo 1>&-', status: 1, error: 'write error' },
  { source: 'command -v echo 1>&-', status: 0 },
  { source: 'command -V echo 1>&-', status: 0 },
  { source: 'type --help', status: 2, output: 'type: type [-afptP] name [name ...]\nDescribe commands available to this shell.\n' },
];

for (const entry of cases) test('command resolution survives every boundary: ' + entry.source, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([
    { name: 'echo', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join(' ') + '\n')); return { exitCode: 0 }; } },
    { name: 'record', execute: () => { throw new Error('lookup must not execute registered commands'); } },
    { name: 'false', execute: () => ({ exitCode: 1 }) },
  ]);
  let execution = new DurableExecution(entry.source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(entry.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, entry.status ?? 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), entry.output ?? '');
    const error = new TextDecoder().decode(execution.result.stderr);
    if (entry.error) assert.ok(error.includes(entry.error), error); else assert.equal(error, '');
  } finally { await fs.destroy(); }
});

test('lookup progress keeps prior output while a signal changes the next function', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "f(){ :; }; trap 'unset -f f' USR1; type -t f f";
  let execution = new DurableExecution(source, { fs, commands }), lookups = 0;
  try {
    for (let count = 0; count < 180 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-command-lookup' && ++lookups === 2) execution.deliverSignal('USR1');
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(lookups, 2);
    assert.equal(execution.result.exitCode, 1); assert.equal(new TextDecoder().decode(execution.result.stdout), 'function\n');
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('resolved modifiers retain function bypass through signals and registered invocation recovery', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0, signalled = false;
  const commands = new CommandRegistry([{ name: 'echo', execute: async context => {
    calls++; await context.stdout.write(new TextEncoder().encode(context.env.X + ':' + context.args.join(' ') + '\n')); return { exitCode: 0 };
  } }]);
  const source = "trap 'echo(){ :; }' USR1; X=prefix command builtin echo yes";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'before-command-resolution') { signalled = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true); assert.equal(calls, 1);
    assert.equal(execution.result.exitCode, 0); assert.equal(new TextDecoder().decode(execution.result.stdout), 'prefix:yes\n');
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('lookup output streams through bounded pipes without replay after restoration', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'command -v : umask | { mapfile -t result; declare -p result; }; type -t command builtin type';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -a result=([0]=":" [1]="umask")\nbuiltin\nbuiltin\nbuiltin\n'); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('lookup and modifier snapshots reject invalid cursors, modes and resolution phases', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  try {
    for (const source of ['command builtin :', 'type -t : umask']) {
      const execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 40; count++) {
        const event = await execution.step();
        if (event.kind === 'before-command-resolution' || event.kind === 'before-command-lookup') break;
      }
      const snapshot = execution.snapshot(), original = JSON.parse(snapshot).frames.at(-1);
      const mutations = original.kind === 'lookup'
        ? [{ index: -1 }, { index: 0 }, { index: 4 }, { status: 3 }, { failed: 'yes' }, { status: 1 }, { options: { ...original.options, mode: 'name' } }]
        : [{ resolution: 'external' }, { resolution: null }, { phase: 'dispatch' }, { phase: 'arguments' }];
      for (const mutation of mutations) {
        const state = JSON.parse(snapshot); Object.assign(state.frames.at(-1), mutation);
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
      }
      await execution.run(); assert.equal(execution.result.exitCode, 0);
    }
  } finally { await fs.destroy(); }
});

test('unavailable hosted builtins are not reported or executable through builtin', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const execution = new DurableExecution('command -v echo; builtin echo unavailable', { fs, commands });
  try {
    await execution.run(); assert.equal(execution.result.exitCode, 1); assert.equal(execution.result.stdout.length, 0);
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'builtin: echo: not a shell builtin\n');
  } finally { await fs.destroy(); }
});

test('nested command modifiers consume one command budget across restoration', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'command builtin command builtin :';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxCommands: 1 } });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, limits: { maxCommands: 1 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});
