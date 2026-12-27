import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded native Bash outcomes.
const fixtures = [
  {
    "source": "set -a; [[ -o allexport ]]; printf '<%s>\\n' \"$?\"",
    "stdout": "<0>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -P; [[ -o physical ]]; printf '<%s>\\n' \"$?\"",
    "stdout": "<0>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -aP; f(){ local -; set +aP; [[ -o allexport ]]; printf '<%s>\\n' \"$?\"; }; f; [[ -o allexport && -o physical ]]; printf '<%s>\\n' \"$?\"",
    "stdout": "<1>\n<0>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "for option in allexport braceexpand errexit noclobber noglob nounset physical pipefail; do set +o \"$option\"; if [[ -o \"$option\" ]]; then printf \"%s:on\\n\" \"$option\"; else printf \"%s:off\\n\" \"$option\"; fi; set -o \"$option\"; if [[ -o \"$option\" ]]; then printf \"%s:on\\n\" \"$option\"; else printf \"%s:off\\n\" \"$option\"; fi; set +o \"$option\"; done",
    "stdout": "allexport:off\nallexport:on\nbraceexpand:off\nbraceexpand:on\nerrexit:off\nerrexit:on\nnoclobber:off\nnoclobber:on\nnoglob:off\nnoglob:on\nnounset:off\nnounset:on\nphysical:off\nphysical:on\npipefail:off\npipefail:on\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s nullglob; for option in nullglob unknown constructor __proto__ toString; do [[ -o \"$option\" ]]; printf \"<%s>\\n\" \"$?\"; done",
    "stdout": "<1>\n<1>\n<1>\n<1>\n<1>\n",
    "stderr": "",
    "status": 0
  }
];

for (const fixture of fixtures) test('option predicates retain current option state across checkpoints: ' + fixture.source, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'printf', execute: async context => {
    const format = context.args[0]; assert.ok(format === '<%s>\\n' || format === '%s:on\\n' || format === '%s:off\\n');
    const output = context.args.slice(1).map(value => format === '<%s>\\n' ? '<' + value + '>\n' : value + (format === '%s:on\\n' ? ':on\n' : ':off\n')).join('');
    await context.stdout.write(new TextEncoder().encode(output)); return { exitCode: 0 };
  } }]);
  let execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 1200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
  } finally { await fs.destroy(); }
});

test('option predicates observe a signal before evaluation and restored function-local settings', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = "trap 'set -a' USR1; f(){ local -; [[ -o allexport ]]; record \"$?\"; }; f; [[ -o allexport ]]; record \"$?\"";
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 220 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'before-conditional-test' && event.operator === '-o') { delivered = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(delivered); assert.deepEqual(rows, [['0'], ['1']]);
  } finally { await fs.destroy(); }
});
