import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { getCommandArguments } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

for (const [format, args] of [
  ['a%nTAIL', "$'bad\\xff'"],
  ['a%*.*nTAIL', "-3 2 $'bad\\xff'"],
] as const) for (const terminator of ['', '-- ']) test(`printf count destinations preserve raw diagnostic bytes: ${terminator}${format}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = `printf -v out ${terminator}'${format}' ${args}; printf 'status:%s\\n' "$?"; declare -p out`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(Buffer.from(execution.result.stdout).toString(), 'status:1\ndeclare -- out="a"\n');
    assert.deepEqual(Buffer.from(execution.result.stderr), Buffer.concat([Buffer.from('printf: `bad'), Buffer.from([255]), Buffer.from("': not a valid identifier\n")]));
  } finally { await fs.destroy(); }
});

test('raw printf formats and NUL-truncated assignment captures keep exact bytes and counts', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'record', execute(context) {
    const args = getCommandArguments(context); rows.push(context.args.map((_, index) => Array.from(args.bytes(index)!))); return { exitCode: 0 };
  } }]);
  const source = "printf -v out $'\\xff%s%n%cTAIL%n' $'\\xfe' first '' second; record \"$out\" \"$first\" \"$second\"";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.stderr.length, 0);
    assert.deepEqual(rows, [[[255, 254], [50], [55]]]);
  } finally { await fs.destroy(); }
});

test('printf count checkpoints bind their destination to the consumed argument', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]), source = "printf 'a%n' name";
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-printf-assignment') break;
    const state = JSON.parse(execution.snapshot());
    state.frames.find((frame: { kind: string }) => frame.kind === 'printf').target.name = 'other';
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
    const previous = JSON.parse(execution.snapshot()); previous.version = 160;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(previous), { fs, commands }), /Invalid durable shell snapshot/);
  } finally { await fs.destroy(); }
});
