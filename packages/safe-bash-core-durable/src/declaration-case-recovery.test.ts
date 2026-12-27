import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution, type Boundary } from './index.js';

const interruptions: { body: string; select: (event: Boundary) => boolean; stdout: string }[] = [
  { body: 'printf -v x %s AbC', select: event => event.kind === 'before-printf-assignment', stdout: 'declare -u x="ABC"\n' },
  { body: 'declare -c x; printf -v x %s hELLO', select: event => event.kind === 'before-printf-assignment', stdout: 'declare -u x="HELLO"\n' },
  { body: 'read x <<<AbC', select: event => event.kind === 'before-read-assignment', stdout: 'declare -u x="ABC"\n' },
  { body: 'x=(AbC DeF)', select: event => event.kind === 'before-array-assignment' && event.key === '0', stdout: 'declare -au x=([0]="ABC" [1]="DEF")\n' },
];
for (const fixture of interruptions) for (const restore of [false, true]) test(`case assignment after signal: ${fixture.body}, restore=${restore}`, async () => {
  const source = `declare -l x; trap 'declare -u x' USR1; ${fixture.body}; declare -p x`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && fixture.select(event)) { interrupted = true; execution.deliverSignal('USR1'); }
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.ok(interrupted); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('case attributes validate the saved environment, locals, function flags and declaration options', async () => {
  const source = 'declare -l x=AbC; f() { local -u x=DeF; declare -l y=GhI; }; declare -fl f; f';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200; count++) {
      const event = await execution.step();
      if (event.kind === 'before-declaration' && event.argument === 'y=GhI') break;
    }
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
    assert.equal(state.frames.at(-1).kind, 'declaration');
    assert.equal(state.caseAttributes.x, 'u');
    for (const mutation of ['environment', 'name', 'local', 'function', 'set', 'unset']) {
      const saved = JSON.parse(snapshot);
      if (mutation === 'environment') saved.caseAttributes.x = 'both';
      if (mutation === 'name') saved.caseAttributes['bad name'] = 'l';
      if (mutation === 'local') saved.frames.find((frame: { kind: string }) => frame.kind === 'call').locals.x.caseAttribute = true;
      if (mutation === 'function') saved.functions[0].caseAttribute = false;
      if (mutation === 'set') saved.frames.at(-1).caseSet = 2;
      if (mutation === 'unset') saved.frames.at(-1).caseUnset = 1;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /snapshot/i, mutation);
    }
    const restored = DurableExecution.restore(source, snapshot, { fs, commands });
    await restored.run();
    assert.equal(JSON.parse(restored.snapshot()).caseAttributes.x, 'l');
  } finally { await fs.destroy(); }
});

test('case conversion consumes the retained work budget after restore', async () => {
  const source = 'declare -u x; printf -v x %s abcdefghijklmnopqrstuvwxyz';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]), execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-printf-assignment') break;
    const state = JSON.parse(execution.snapshot()); state.limits.maxPatternSteps = state.patternSteps;
    const restored = DurableExecution.restore(source, JSON.stringify(state), { fs, commands, limits: { maxPatternSteps: 1000000 } });
    assert.equal(JSON.parse(restored.snapshot()).limits.maxPatternSteps, state.patternSteps);
    await assert.rejects(restored.run(), /work limit|pattern.*limit/i);
  } finally { await fs.destroy(); }
});
