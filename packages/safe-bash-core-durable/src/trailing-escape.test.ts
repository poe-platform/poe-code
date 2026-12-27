import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { getCommandArguments, writeFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results; reference tools do not run in unit tests.
const cases = [
  {"body": "printf '%s' foo\\", "mode": "direct", "source": "printf '%s' foo\\", "status": 0, "stdout": "foo\\", "diagnostic": false},
  {"body": "printf '%s' foo\\", "mode": "source", "source": "source /script; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": "foo\\:0:", "diagnostic": false},
  {"body": "printf '%s' foo\\", "mode": "stream", "source": "source /dev/stdin < /script; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": "foo\\:0:", "diagnostic": false},
  {"body": "printf '%s' foo\\", "mode": "eval", "source": "eval 'printf '\\''%s'\\'' foo\\'; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": "foo\\:0:", "diagnostic": false},
  {"body": "printf '%s' \\", "mode": "direct", "source": "printf '%s' \\", "status": 0, "stdout": "\\", "diagnostic": false},
  {"body": "printf '%s' \\", "mode": "source", "source": "source /script; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": "\\:0:", "diagnostic": false},
  {"body": "printf '%s' \\", "mode": "stream", "source": "source /dev/stdin < /script; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": "\\:0:", "diagnostic": false},
  {"body": "printf '%s' \\", "mode": "eval", "source": "eval 'printf '\\''%s'\\'' \\'; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": "\\:0:", "diagnostic": false},
  {"body": "x=foo\\", "mode": "direct", "source": "x=foo\\", "status": 0, "stdout": "", "diagnostic": false},
  {"body": "x=foo\\", "mode": "source", "source": "source /script; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": ":0:foo\\", "diagnostic": false},
  {"body": "x=foo\\", "mode": "stream", "source": "source /dev/stdin < /script; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": ":0:foo\\", "diagnostic": false},
  {"body": "x=foo\\", "mode": "eval", "source": "eval 'x=foo\\'; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": ":0:foo\\", "diagnostic": false},
  {"body": "printf \"foo\\", "mode": "direct", "source": "printf \"foo\\", "status": 2, "stdout": "", "diagnostic": true},
  {"body": "printf \"foo\\", "mode": "source", "source": "source /script; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": ":2:", "diagnostic": true},
  {"body": "printf \"foo\\", "mode": "stream", "source": "source /dev/stdin < /script; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": ":2:", "diagnostic": true},
  {"body": "printf \"foo\\", "mode": "eval", "source": "eval 'printf \"foo\\'; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": ":2:", "diagnostic": true},
  {"body": "printf 'foo\\", "mode": "direct", "source": "printf 'foo\\", "status": 2, "stdout": "", "diagnostic": true},
  {"body": "printf 'foo\\", "mode": "source", "source": "source /script; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": ":2:", "diagnostic": true},
  {"body": "printf 'foo\\", "mode": "stream", "source": "source /dev/stdin < /script; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": ":2:", "diagnostic": true},
  {"body": "printf 'foo\\", "mode": "eval", "source": "eval 'printf '\\''foo\\'; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": ":2:", "diagnostic": true},
  {"body": "printf '%s' foo\\\n", "mode": "direct", "source": "printf '%s' foo\\\n", "status": 0, "stdout": "foo", "diagnostic": false},
  {"body": "printf '%s' foo\\\n", "mode": "source", "source": "source /script; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": "foo:0:", "diagnostic": false},
  {"body": "printf '%s' foo\\\n", "mode": "stream", "source": "source /dev/stdin < /script; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": "foo:0:", "diagnostic": false},
  {"body": "printf '%s' foo\\\n", "mode": "eval", "source": "eval 'printf '\\''%s'\\'' foo\\\n'; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": "foo:0:", "diagnostic": false},
  {"body": "printf '%s' foo\\\nbar\\", "mode": "direct", "source": "printf '%s' foo\\\nbar\\", "status": 0, "stdout": "foobar\\", "diagnostic": false},
  {"body": "printf '%s' foo\\\nbar\\", "mode": "source", "source": "source /script; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": "foobar\\:0:", "diagnostic": false},
  {"body": "printf '%s' foo\\\nbar\\", "mode": "stream", "source": "source /dev/stdin < /script; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": "foobar\\:0:", "diagnostic": false},
  {"body": "printf '%s' foo\\\nbar\\", "mode": "eval", "source": "eval 'printf '\\''%s'\\'' foo\\\nbar\\'; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": "foobar\\:0:", "diagnostic": false},
  {"body": "printf ${x:-foo\\", "mode": "direct", "source": "printf ${x:-foo\\", "status": 2, "stdout": "", "diagnostic": true},
  {"body": "printf ${x:-foo\\", "mode": "source", "source": "source /script; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": ":2:", "diagnostic": true},
  {"body": "printf ${x:-foo\\", "mode": "stream", "source": "source /dev/stdin < /script; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": ":2:", "diagnostic": true},
  {"body": "printf ${x:-foo\\", "mode": "eval", "source": "eval 'printf ${x:-foo\\'; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": ":2:", "diagnostic": true},
  {"body": "printf $((1+\\", "mode": "direct", "source": "printf $((1+\\", "status": 2, "stdout": "", "diagnostic": true},
  {"body": "printf $((1+\\", "mode": "source", "source": "source /script; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": ":2:", "diagnostic": true},
  {"body": "printf $((1+\\", "mode": "stream", "source": "source /dev/stdin < /script; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": ":2:", "diagnostic": true},
  {"body": "printf $((1+\\", "mode": "eval", "source": "eval 'printf $((1+\\'; printf \":%s:%s\" \"$?\" \"$x\"", "status": 0, "stdout": ":2:", "diagnostic": true},
];

for (const fixture of cases) for (const restore of fixture.mode === 'direct' && fixture.status === 2 ? [false] : [false, true]) test(`trailing escape: ${fixture.mode}, ${JSON.stringify(fixture.body)}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    await writeFuseFile(fs, '/script', new TextEncoder().encode(fixture.body));
    if (fixture.mode === 'direct' && fixture.status === 2) {
      assert.throws(() => new DurableExecution(fixture.source, { fs, commands }), SyntaxError); return;
    }
    let execution = new DurableExecution(fixture.source, { fs, commands });
    if (!restore) await execution.run();
    else for (let count = 0; count < 2000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(execution.result.stderr.length > 0, fixture.diagnostic);
  } finally { await fs.destroy(); }
});

for (const [body, last, status] of [
  ['record first\nrecord last\\', 'last\\', 0],
  ['record first\nrecord x\\\ny\\', 'xy\\', 0],
  ['record first\nrecord "last\\', null, 2],
  ['record first\nrecord ${v:-x\\', null, 2],
] as const) for (const restore of [false, true]) test(`trailing escape at streamed EOF: ${JSON.stringify(body)}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let producers = 0;
  const commands = new CommandRegistry([
    { name: 'produce', async execute(context) { producers++; await context.stdout.write(new TextEncoder().encode(body)); return { exitCode: 0 }; } },
    { name: 'record', execute(context) { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'source <(produce); record final "$?"';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
  try {
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(producers, 1);
    assert.deepEqual(rows, [['first'], ...last === null ? [] : [[last]], ['final', String(status)]]);
    assert.equal(execution.result.stderr.length > 0, status === 2);
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});

for (const mode of ['direct', 'source', 'stream', 'eval'] as const) for (const restore of [false, true]) test(`raw bytes before a trailing escape: ${mode}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const body = [...new TextEncoder().encode('record '), 255, 92];
  const source = mode === 'direct' ? Uint8Array.from(body) : mode === 'eval' ? Uint8Array.from([...new TextEncoder().encode("eval '"), ...body, 39]) : mode === 'source' ? 'source /script' : 'source /dev/stdin < /script';
  const commands = new CommandRegistry([{ name: 'record', execute(context) { rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 }; } }]);
  try {
    await writeFuseFile(fs, '/script', Uint8Array.from(body));
    let execution = new DurableExecution(source, { fs, commands });
    if (!restore) await execution.run();
    else for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows, [[[255, 92]]]); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});
