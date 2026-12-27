import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

function nested(depth: number, marker = false, escaped = false): string {
  let source = escaped ? 'a=(\\\x01)' : 'a=("\x01")';
  for (let index = 0; index < depth; index++) source = `a=("$(${marker ? 'record forbidden; ' : ''}${source}; printf %s "\${a[@]}")")`;
  return source;
}

for (const escaped of [false, true]) for (const bytes of [false, true]) test(`initial parsing bounds generated control-byte literals: bytes=${bytes}, escaped=${escaped}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([]), text = nested(17, false, escaped);
  const source = bytes ? new TextEncoder().encode(text) : text;
  try {
    assert.ok(text.length < 600);
    assert.throws(() => new DurableExecution(source, { fs, commands, limits: { maxSyntaxDepth: 128, maxPatternSteps: 4096 } }), /Pattern work limit exceeded/);
  } finally { await fs.destroy(); }
});

for (const mode of ['eval', 'source', 'stdin']) test(`dynamic parsing rejects generated control bytes before body effects: ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), calls: string[] = [], program = nested(17, true);
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'record', execute(context) { calls.push(context.args[0]!); return { exitCode: 0 }; } }]);
  try {
    if (mode === 'source') await writeFuseFile(fs, '/script', new TextEncoder().encode(program));
    const source = `record before; ${mode === 'eval' ? 'eval "$program"' : mode === 'source' ? '. /script' : '. /dev/stdin'}; record after`;
    const execution = new DurableExecution(source, { fs, commands, env: { program, LC_ALL: 'en_US.utf8' }, ...(mode === 'stdin' ? { stdin: program + '\n' } : {}), limits: { maxSyntaxDepth: 128, maxPatternSteps: 20000 } });
    await assert.rejects(execution.run(), /Pattern work limit exceeded/);
    assert.deepEqual(calls, ['before']);
  } finally { await fs.destroy(); }
});

for (const escaped of [false, true]) for (const depth of [1, 3]) test(`generated literals retain their charged work through recovery: depth=${depth}, escaped=${escaped}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = `${nested(depth, false, escaped)}; printf %s "\${a[@]}"`;
  try {
    const direct = new DurableExecution(source, { fs, commands });
    const initial = JSON.parse(direct.snapshot()); assert.ok(initial.patternSteps > 0);
    initial.patternSteps--;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(initial), { fs, commands }), /snapshot/i);
    initial.patternSteps++;
    assert.throws(() => DurableExecution.restore(source, direct.snapshot(), { fs, commands, limits: { maxPatternSteps: initial.patternSteps - 1 } }), /[Pp]attern|limit/);
    await direct.run();
    let resumed = new DurableExecution(source, { fs, commands });
    for (let steps = 0; steps < 1200 && resumed.executionState !== 'finished'; steps++) {
      await resumed.step();
      resumed = DurableExecution.restore(source, resumed.snapshot(), { fs, commands, invocations: resumed.invocations });
    }
    assert.equal(resumed.executionState, 'finished'); assert.equal(resumed.result.exitCode, 0);
    assert.deepEqual(resumed.result.stdout, direct.result.stdout); assert.deepEqual(resumed.result.stderr, direct.result.stderr);
    assert.equal(JSON.parse(resumed.snapshot()).patternSteps, JSON.parse(direct.snapshot()).patternSteps);
  } finally { await fs.destroy(); }
});

for (const mode of ['eval', 'source', 'stdin', 'translation']) test(`dynamic control-byte parsing carries its work through every checkpoint: ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const program = `${nested(2)}; printf %s "\${a[@]}"\n`;
  const source = mode === 'translation' ? `printf %s $"hello"; ${program}` : mode === 'eval' ? 'eval "$program"' : mode === 'source' ? '. /script' : '. /dev/stdin';
  const options = { fs, commands, env: { program, LC_ALL: 'en_US.utf8' }, ...(mode === 'stdin' ? { stdin: program } : {}) };
  try {
    if (mode === 'source') await writeFuseFile(fs, '/script', new TextEncoder().encode(program));
    const direct = new DurableExecution(source, options); await direct.run();
    let resumed = new DurableExecution(source, options);
    for (let steps = 0; steps < 1200 && resumed.executionState !== 'finished'; steps++) {
      await resumed.step();
      resumed = DurableExecution.restore(source, resumed.snapshot(), { fs, commands, invocations: resumed.invocations,
        files: resumed.files, fileOpenings: resumed.fileOpenings, descriptorResolutions: resumed.descriptorResolutions,
        directories: resumed.directories, directoryOpenings: resumed.directoryOpenings, globStats: resumed.globStats });
    }
    assert.equal(resumed.executionState, 'finished'); assert.equal(resumed.result.exitCode, 0);
    assert.deepEqual(resumed.result.stdout, direct.result.stdout); assert.deepEqual(resumed.result.stderr, direct.result.stderr);
    assert.equal(JSON.parse(resumed.snapshot()).patternSteps, JSON.parse(direct.snapshot()).patternSteps);
  } finally { await fs.destroy(); }
});
