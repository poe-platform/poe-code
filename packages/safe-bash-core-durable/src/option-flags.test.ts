import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

const cases = [
  { name: 'plain, braced, length and default operators',
    source: 'record "$-" "${-}" "${#-}" "${-:-fallback}" "${-+set}"',
    calls: [['B', 'B', '1', 'B', 'set']] },
  { name: 'empty flags remain set under nounset and default operators',
    source: 'set +B; record "$-" "${#-}" "${-:-fallback}" "${--fallback}" "${-+set}" "${-:+nonempty}"; set -u; record "$-"',
    calls: [['', '0', 'fallback', '', 'set', ''], ['u']] },
  { name: 'all implemented flags follow shell ordering and support transformations',
    source: 'set -aefmuBCP; record "$-" "${-:1:3}" "${-//[ae]/_}" "${-@Q}" "${-#a}" "${-%P}" "${-@L}" "${-@a}" "${-@A}"',
    calls: [['aefmuBCP', 'efm', '__fmuBCP', "'aefmuBCP'", 'efmuBCP', 'aefmuBC', 'aefmubcp', '', '']] },
  { name: 'indirect references select flags without confusing last-background defaults',
    source: 'ref=-; record "${!ref}" "${!ref@Q}" "${!ref,,}" "${!ref:-fallback}" "${!-fallback}"; set +B; record "${!ref:-fallback}"',
    calls: [['B', "'B'", 'b', 'B', 'fallback'], ['fallback']] },
  { name: 'splitting, arithmetic and conditional operands use current options',
    source: 'IFS=B; record $- "$-"; set +B; record $- "$-" "$(( ${#-} + 2 ))"; [[ $- == "" ]] && record matched',
    calls: [['', 'B'], ['', '2'], ['matched']] },
  { name: 'function option scopes and explicit subshells survive checkpoints',
    source: 'f() { local -; set -uf; record "$-"; (set -C; record "$-"); record "$-"; }; f; record "$-"',
    calls: [['fuB'], ['fuBC'], ['fuB'], ['B']] },
  { name: 'substitutions inherit selected options and clear errexit',
    source: 'set -ef; record "$(record inner "$-"; printf %s "$-")" "$-"; shopt -s inherit_errexit; record "$(printf %s "$-")"',
    calls: [['inner', 'fB'], ['fB', 'efB'], ['efB']] },
  { name: 'named options, pipeline stages and background tasks isolate changes',
    source: 'set -o nounset; set -o pipefail; { set -f; printf %s "$-"; } | { read -r value; record "$value" "$-"; }; { set -C; record "$-"; } & wait; record "$-"',
    calls: [['fuB', 'uB'], ['uBC'], ['uB']] },
];

for (const fixture of cases) for (const restore of [false, true]) {
  test(`option flags ${fixture.name}${restore ? ' across every checkpoint' : ''}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const calls: string[][] = [];
    const commands = new CommandRegistry([createPrintfCommand(), { name: 'record', execute: context => {
      calls.push([...context.args]); return { exitCode: 0 };
    } }]);
    try {
      let execution = new DurableExecution(fixture.source, { commands, fs });
      for (let count = 0; count < 1200; count++) {
        const event = await execution.step();
        if (restore) execution = DurableExecution.restore(fixture.source, JSON.parse(JSON.stringify(execution.snapshot())), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished');
      assert.equal(execution.result.exitCode, 0);
      assert.equal(new TextDecoder().decode(execution.result.stderr), '');
      assert.deepEqual(calls, fixture.calls);
    } finally { await fs.destroy(); }
  });
}

for (const [source, status] of [['set +B; record "${-:=value}"', 1], ['set +B; record "${-:?required}"', 127]] as const) {
  test(`option flags preserve failure unwinding for ${source}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const calls: string[][] = [];
    const commands = new CommandRegistry([createPrintfCommand(), { name: 'record', execute: context => {
      calls.push([...context.args]); return { exitCode: 0 };
    } }]);
    try {
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 120; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, JSON.parse(JSON.stringify(execution.snapshot())), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished');
      assert.equal(execution.result.exitCode, status);
      assert.deepEqual(calls, []);
      assert.ok(execution.result.stderr.length > 0);
    } finally { await fs.destroy(); }
  });
}

for (const operator of ['^', '^^', ',', ',,']) {
  test(`direct flag case modification ${operator} rejects before evaluating its operand`, async () => {
    const fs = createMemoryFuseFileSystem();
    const calls: string[][] = [];
    const commands = new CommandRegistry([{ name: 'record', execute: context => {
      calls.push([...context.args]); return { exitCode: 0 };
    } }]);
    const source = 'trap \'record exit "$?"\' EXIT; record before; record "${-' + operator + '$(record unexpected)}"; record after';
    try {
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 150; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished');
      assert.equal(execution.result.exitCode, 1);
      assert.deepEqual(calls, [['before'], ['exit', '1']]);
      assert.equal(new TextDecoder().decode(execution.result.stderr), '${-' + operator + '$(record unexpected)}: bad substitution\n');
    } finally { await fs.destroy(); }
  });
}

test('a sampled flag transform survives a signal changing options before restore', async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    calls.push([...context.args]); return { exitCode: 0 };
  } }]);
  const source = 'trap \'set +B; set -u\' USR1; record "${-@Q}" "$-"';
  let sent = false;
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 180; count++) {
      const event = await execution.step();
      if (!sent && event.kind === 'before-parameter-transform') { execution.deliverSignal('USR1'); sent = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(sent, true);
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(calls, [["'B'", 'u']]);
  } finally { await fs.destroy(); }
});

test('bad flag substitution checkpoints reject forged source and reference ownership', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const source = ': "${-,,}"';
  try {
    const execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 30; count++) {
      const event = await execution.step();
      if (event.kind !== 'before-bad-substitution') continue;
      const original = execution.snapshot();
      for (const edit of ['source', 'reference', 'version']) {
        const state = JSON.parse(original);
        if (edit === 'source') state.frames.at(-1).source = '${different}';
        else if (edit === 'reference') state.frames.at(-1).reference = 0;
        else state.version = 150;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { commands, fs }), TypeError, edit);
      }
      const restored = DurableExecution.restore(source, original, { commands, fs });
      assert.equal((await restored.run()).exitCode, 1);
      return;
    }
    assert.fail('bad substitution boundary was not reached');
  } finally { await fs.destroy(); }
});
