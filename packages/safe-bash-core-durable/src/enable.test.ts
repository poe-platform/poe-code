import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

test('enable changes core builtin dispatch and builtin lookup across every checkpoint', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [], calls: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'record', execute(context) { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'read', execute(context) { calls.push([...context.args]); return { exitCode: 42 }; } },
  ]);
  const source = "enable -n read; read x; record \"$?\"; builtin read x; record \"$?\"; enable read; read x <<<'value'; record \"$?\" \"$x\"";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['42'], ['1'], ['0', 'value']]);
    assert.deepEqual(calls, [['x']]);
    assert.equal(Buffer.from(execution.result.stderr).toString(), 'builtin: read: not a shell builtin\n');
  } finally { await fs.destroy(); }
});

test('disabling printf uses its registered command while enabling restores shell assignment', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'record', execute(context) { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = "enable -n printf; printf -v x '%s' external; record \"$?\" \"${x-unset}\"; enable printf; printf -v x '%s' builtin; record \"$?\" \"$x\"";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['1', 'unset'], ['0', 'builtin']]);
  } finally { await fs.destroy(); }
});

test('builtin enablement is isolated in subshells and retained after function calls', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = "( enable -n read; type -t read ); type -t read; f(){ enable -n read; }; f; type -t read; enable read; type -t read";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(Buffer.from(execution.result.stdout).toString(), 'builtin\nbuiltin\n');
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('enable continues valid operands after an invalid name and lists disabled builtins', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = "enable -n missing read printf; builtin type -t read; enable -n; enable read printf; enable -n";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(Buffer.from(execution.result.stdout).toString(), 'enable -n printf\nenable -n read\n');
    assert.equal(Buffer.from(execution.result.stderr).toString(), 'enable: missing: not a shell builtin\n');
  } finally { await fs.destroy(); }
});

const cases = [
  { source: 'enable -n read; enable -n read; enable -n; enable read read; enable -n', output: 'enable -n read\n' },
  { source: 'enable -n read; read x; printf "%s" "$?"', output: '127', error: 'read: command not found\n' },
  { source: 'enable -n :; :; printf "%s" "$?"', output: '127', error: ':: command not found\n' },
  { source: 'enable -n read; builtin read x', status: 1, error: 'builtin: read: not a shell builtin\n' },
  { source: 'enable -n read; command read x', status: 127, error: 'read: command not found\n' },
  { source: 'enable -n enable; enable read', status: 127, error: 'enable: command not found\n' },
  { source: 'enable -n enable; builtin enable read', status: 1, error: 'builtin: enable: not a shell builtin\n' },
  { source: 'enable -n enable read; builtin read x', status: 1, error: 'builtin: read: not a shell builtin\n' },
  { source: 'enable -n read; read(){ printf function; }; read; command read x; builtin type -t read', output: 'functionfunction\n', error: 'read: command not found\n' },
  { source: 'enable(){ printf function; }; enable -n read; command enable -n read; type -t read', output: 'function', status: 1 },
  { source: 'enable -n command; command printf ignored; printf "%s" "$?"', output: '19' },
  { source: 'enable -n builtin; builtin read ignored; printf "%s" "$?"', output: '19' },
  { source: 'enable -n type; type read; printf "%s" "$?"', output: '19' },
  { source: 'enable -n exec; exec printf ignored; printf "%s" "$?"', output: '19' },
  { source: 'enable -n exec; builtin exec printf ignored', status: 1, error: 'builtin: exec: not a shell builtin\n' },
  { source: 'enable -n builtin; command builtin printf ignored; printf "%s" "$?"', output: '19' },
  { source: 'enable -n command; builtin command printf ignored', status: 1, error: 'builtin: command: not a shell builtin\n' },
  { source: 'enable -n printf; type -t printf; type -P printf; command -V printf; builtin printf nope', output: 'file\nprintf\nprintf is printf\n', status: 1, error: 'builtin: printf: not a shell builtin\n' },
  { source: 'enable -n read; ( enable read; type -t read ); type -t read', output: 'builtin\n', status: 1 },
  { source: 'x=$(enable -n read; enable -n); printf "%s\n" "$x"; type -t read', output: 'enable -n read\nbuiltin\n' },
  { source: 'enable -n read | :; type -t read', output: 'builtin\n' },
  { source: 'shopt -s lastpipe; : | enable -n read; type -t read', status: 1 },
  { source: 'enable -n read & wait; type -t read', output: 'builtin\n' },
  { source: 'enable -n read; ( enable read; exit 7 ); enable -n', output: 'enable -n read\n' },
  { source: 'f(){ local -; enable -n read; }; f; enable -n', output: 'enable -n read\n' },
  { source: 'enable -n read; enable -p read; enable -n', enabledListing: true, suffix: 'enable -n read\n' },
  { source: 'enable -n read; enable -sn', output: '' },
  { source: 'enable -n : read; enable -ns', output: 'enable -n :\n' },
  { source: 'enable -ns read; enable -n', output: 'enable -n read\n' },
  { source: 'enable -na read; enable -n', output: 'enable -n read\n' },
  { source: 'enable -n read; enable -n -- read; enable -- read; enable -n', output: '' },
  { source: 'enable missing read absent; enable -n', error: 'enable: missing: not a shell builtin\nenable: absent: not a shell builtin\n' },
  { source: 'enable -n -- -; enable -n', error: 'enable: -: not a shell builtin\n' },
  { source: 'enable -n ""', status: 1, error: 'enable: : not a shell builtin\n' },
  { source: 'enable -z read', status: 2, error: 'enable: -z: invalid option\nenable: usage: enable [-anps] [name ...]\n' },
  { source: '! enable -n missing', error: 'enable: missing: not a shell builtin\n' },
  { source: 'set -e; enable -n read missing printf; printf ignored', status: 1, error: 'enable: missing: not a shell builtin\n' },
  { source: 'enable -n read; enable -n 1>&-', status: 1, writeError: true },
  ...['export', 'declare', 'typeset', 'local', 'readonly'].map(name => ({
    source: `enable -n ${name}; ${name}(){ printf '<%s>' "$@"; }; x='a b'; ${name} y=$x`, output: '<y=a><b>',
  })),
  ...['declare', 'typeset', 'local', 'readonly'].flatMap(name => [
    { source: `enable -n ${name}; ${name}(){ printf '<%s>' "$@"; }; x='a b'; ${name} y[0]=$x`, output: '<y[0]=a><b>' },
    { source: `enable -n ${name}; ${name}(){ printf '<%s>' "$@"; }; ${name} y=(a b)`, output: '<y=(a b)>' },
    { source: `enable -n ${name}; ${name}(){ printf '<%s>' "$@"; }; x='a b'; ${name} y=($x $(printf side) "$x")`, output: '<y=(a><b side a b)>' },
  ]),
  { source: 'enable -n declare; declare(){ printf "<%s>" "$@"; }; x="a b"; declare y\\\n[0]=$x', output: '<y[0]=a><b>' },
  { source: 'enable -n declare; declare(){ printf "<%s>" "$@"; }; declare y=(one \\\ntwo)', output: '<y=(one two)>' },
];

for (const entry of cases) for (const restore of [false, true]) test(`${restore ? 'restored' : 'continuous'} enable: ${entry.source}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand(), ...['command', 'builtin', 'exec', 'type'].map(name => ({ name, execute: () => ({ exitCode: 19 }) }))]);
  let execution = new DurableExecution(entry.source, { fs, commands });
  try {
    for (let count = 0; count < 700 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(entry.source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, entry.status ?? 0);
    const output = Buffer.from(execution.result.stdout).toString(), error = Buffer.from(execution.result.stderr).toString();
    if (entry.enabledListing) { assert.ok(output.includes('enable enable\n')); assert.ok(output.endsWith(entry.suffix!)); assert.ok(!output.includes('enable read\n')); }
    else assert.equal(output, entry.output ?? '');
    if (entry.writeError) assert.match(error, /enable: write error:/); else assert.equal(error, entry.error ?? '');
  } finally { await fs.destroy(); }
});

test('enable pauses before every change and keeps the remaining operands after disabling itself', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'enable -n read enable :';
  let execution = new DurableExecution(source, { fs, commands });
  const observed: string[] = [];
  try {
    for (let count = 0; count < 50 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-builtin-change') {
        assert.equal(event.enabled, false); assert.deepEqual(JSON.parse(execution.snapshot()).disabledBuiltins, observed); observed.push(event.name as string);
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(observed, ['read', 'enable', ':']);
    assert.deepEqual(JSON.parse(execution.snapshot()).disabledBuiltins, observed);
  } finally { await fs.destroy(); }
});

test('enable keeps selected listing rows while a trap changes the builtin inventory', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = "enable -n printf read; trap 'enable read' USR1; enable -n; enable -n";
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let count = 0; count < 160 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-builtin-listing' && !signalled) { execution.deliverSignal('USR1'); signalled = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true);
    assert.equal(Buffer.from(execution.result.stdout).toString(), 'enable -n printf\nenable -n read\nenable -n printf\n');
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('enable listing streams through bounded pipes and resumes without duplicated rows', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = 'enable -n printf read; enable -n | { enable read; while read -r row; do printf "%s\\n" "$row"; done; }';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } }), buffered = false;
  try {
    for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      const snapshot = execution.snapshot(); buffered ||= Object.values(JSON.parse(snapshot).pipes).some((pipe) => (pipe as { bytes: number[] }).bytes.length > 0);
      execution = DurableExecution.restore(source, snapshot, { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(buffered);
    assert.equal(Buffer.from(execution.result.stdout).toString(), 'enable -n printf\nenable -n read\n');
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('restore rejects malformed enable state before running commands', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'enable -n read :';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    while ((await execution.step()).kind !== 'before-builtin-change') { /* reach first mutation */ }
    const snapshot = execution.snapshot();
    for (const change of [
      (state: { version?: number; disabledBuiltins?: string[]; frames: { index: number; options: { disable: boolean }; names: unknown }[] }) => { state.disabledBuiltins = ['read', 'read']; },
      (state: { version?: number; disabledBuiltins?: string[]; frames: { index: number; options: { disable: boolean }; names: unknown }[] }) => { state.disabledBuiltins = ['missing']; },
      (state: { version?: number; disabledBuiltins?: string[]; frames: { index: number; options: { disable: boolean }; names: unknown }[] }) => { delete state.disabledBuiltins; },
      (state: { version?: number; disabledBuiltins?: string[]; frames: { index: number; options: { disable: boolean }; names: unknown }[] }) => { state.frames.at(-1)!.index = 0; },
      (state: { version?: number; disabledBuiltins?: string[]; frames: { index: number; options: { disable: boolean }; names: unknown }[] }) => { state.frames.at(-1)!.index = 20; },
      (state: { version?: number; disabledBuiltins?: string[]; frames: { index: number; options: { disable: boolean }; names: unknown }[] }) => { state.frames.at(-1)!.options.disable = false; },
      (state: { version?: number; disabledBuiltins?: string[]; frames: { index: number; options: { disable: boolean }; names: unknown }[] }) => { state.frames.at(-1)!.names = []; },
      (state: { version?: number; disabledBuiltins?: string[]; frames: { index: number; options: { disable: boolean }; names: unknown }[] }) => { state.version = 161; },
    ]) {
      const state = JSON.parse(snapshot); change(state);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
    }
  } finally { await fs.destroy(); }
});

for (const disable of [false, true]) test(`selected invocation retains ${disable ? 'external' : 'builtin'} classification across a trap and restore`, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'echo', async execute(context) { await context.stdout.write(new TextEncoder().encode(context.args.join(''))); return { exitCode: 0 }; } }]);
  const source = `trap 'printf chld' CHLD; trap 'enable ${disable ? '' : '-n '}echo' USR1; ${disable ? 'enable -n echo;' : ''} echo first; echo second`;
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'before-invocation') { execution.deliverSignal('USR1'); signalled = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(signalled);
    assert.equal(Buffer.from(execution.result.stdout).toString(), disable ? 'firstchldsecond' : 'firstsecondchld');
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('disabled hosted builtins participate in foreground job control', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = 'set -m; enable -n printf; printf external; enable printf; printf builtin';
  let execution = new DurableExecution(source, { fs, commands }), starts = 0;
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      if ((await execution.step()).kind === 'foreground-started') starts++;
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(starts, 1);
    assert.equal(Buffer.from(execution.result.stdout).toString(), 'externalbuiltin'); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('enable retains raw operand bytes in diagnostics and continues valid operands', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "enable -n $'bad\\xff' read; enable -n; enable $'-\\xfe'";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 2);
    assert.equal(Buffer.from(execution.result.stdout).toString(), 'enable -n read\n');
    assert.deepEqual(Buffer.from(execution.result.stderr), Buffer.concat([Buffer.from('enable: bad'), Buffer.from([255]), Buffer.from(': not a shell builtin\nenable: -'), Buffer.from([254]), Buffer.from(': invalid option\nenable: usage: enable [-anps] [name ...]\n')]));
  } finally { await fs.destroy(); }
});

test('enable listings validate saved names and option filters', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'enable -n read :; enable -n';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    while ((await execution.step()).kind !== 'before-builtin-listing') { /* reach first row */ }
    const snapshot = execution.snapshot();
    for (const rows of [[{ name: 'missing', disabled: true }], [{ name: ':', disabled: false }], [{ name: ':', disabled: true }, { name: ':', disabled: true }], [{ name: 'read', disabled: true }, { name: ':', disabled: true }]]) {
      const state = JSON.parse(snapshot); state.frames.at(-1).names = rows;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
    }
  } finally { await fs.destroy(); }
});

for (const source of [
  'enable -n declare\ndeclare y=(a b)',
  "enable -n declare; eval 'declare y=(a b)'",
  "enable -n declare; source /dev/stdin <<'EOF'\ndeclare y=(a b)\nEOF",
]) test('disabled declarations affect newly parsed input units: ' + source, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 160 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 2);
    assert.ok(execution.result.stderr.length > 0);
  } finally { await fs.destroy(); }
});

test('compiled source identity includes builtin enablement across repeated evals', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = "line='declare a=(one two); printf \"<%s>\" \"${a[*]}\"'; eval \"$line\"; enable -n declare; eval \"$line\"; printf '[%s]' \"$?\"; enable declare; eval \"$line\"";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(Buffer.from(execution.result.stdout).toString(), '<one two>[2]<one two>');
    assert.ok(execution.result.stderr.length > 0);
  } finally { await fs.destroy(); }
});

test('streamed source saves enablement for each input unit', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = "source /dev/stdin <<'EOF'\nenable -n declare\ndeclare(){ printf '<%s>' \"$@\"; }\nx='a b'; declare y[0]=$x\nenable declare\nunset -f declare\ndeclare y=(one two)\nprintf '<%s>' \"${y[*]}\"\nEOF";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 450 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(Buffer.from(execution.result.stdout).toString(), '<y[0]=a><b><one two>'); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('enable help and listings report only available builtins', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  try {
    const help = await new DurableExecution('enable --help', { fs, commands }).run();
    assert.equal(help.exitCode, 2); assert.equal(help.stderr.length, 0); assert.match(Buffer.from(help.stdout).toString(), /Enable or disable shell builtins/);
    const listing = await new DurableExecution('enable -n read; enable -a', { fs, commands }).run();
    const lines = Buffer.from(listing.stdout).toString().trim().split('\n');
    assert.ok(lines.includes('enable enable')); assert.ok(lines.includes('enable -n read')); assert.ok(!lines.includes('enable printf'));
    assert.equal(new Set(lines).size, lines.length); assert.equal(listing.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('enable listing releases a blocked writer after its reader exits', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = 'enable -a | { read -r row; printf "%s" "$row"; }; printf "<%s>" "${PIPESTATUS[*]}"';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(Buffer.from(execution.result.stdout).toString(), 'enable .<141 0>'); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('restore rejects a registry command forged as a hosted builtin invocation', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([{ name: 'record', execute: () => ({ exitCode: 0 }) }]);
  const source = 'record';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    while ((await execution.step()).kind !== 'before-invocation') { /* reach selected invocation */ }
    const state = JSON.parse(execution.snapshot()); state.frames.at(-1).external = false;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
  } finally { await fs.destroy(); }
});

test('enable diagnoses the first invalid option byte of a multibyte character', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  try {
    const result = await new DurableExecution('enable -é', { fs, commands }).run();
    assert.equal(result.exitCode, 2);
    assert.deepEqual(Buffer.from(result.stderr), Buffer.concat([Buffer.from('enable: -'), Buffer.from([195]), Buffer.from(': invalid option\nenable: usage: enable [-anps] [name ...]\n')]));
  } finally { await fs.destroy(); }
});
