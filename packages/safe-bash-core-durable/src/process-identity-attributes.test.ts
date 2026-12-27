import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash stdin output; diagnostics use the execution's virtual PIDs.
const cases = [
  {
    "source": "root=$$; declare -a BASHPID; [[ ${BASHPID[0]} == \"$root\" ]] && printf copied; BASHPID[1]=7; printf \":%s:%s\" \"${BASHPID[1]}\" \"${BASHPID@a}\"",
    "stdout": "copied:7:ai",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$$; declare -A BASHPID; [[ ${BASHPID[0]} == \"$root\" ]] && printf copied; BASHPID[k]=7; printf \":%s:%s\" \"${BASHPID[k]}\" \"${BASHPID@a}\"",
    "stdout": "copied:7:Ai",
    "stderr": "",
    "status": 0
  },
  {
    "source": "parent=$PPID; declare -a PPID; printf \"%s:%s:\" \"$?\" \"${PPID@a}\"; [[ ${PPID[0]} == \"$parent\" ]] && printf same",
    "stdout": "0:air:same",
    "stderr": "",
    "status": 0
  },
  {
    "source": "parent=$PPID; declare -A PPID; printf \"%s:%s:\" \"$?\" \"${PPID@a}\"; [[ ${PPID[0]} == \"$parent\" ]] && printf same",
    "stdout": "0:Air:same",
    "stderr": "",
    "status": 0
  },
  {
    "source": "parent=$PPID; declare -n PPID; printf \"%s:%s:\" \"$?\" \"${PPID@a}\"; [[ $PPID == \"$parent\" ]] && printf same",
    "stdout": "1:ir:same",
    "stderr": "declare: `1': invalid variable name for name reference\n",
    "status": 0
  },
  {
    "source": "root=$BASHPID; declare -n BASHPID; printf \"%s:%s:\" \"$?\" \"${BASHPID@a}\"; [[ $BASHPID == \"$root\" ]] && printf same",
    "stdout": "1:i:same",
    "stderr": "declare: `2': invalid variable name for name reference\n",
    "status": 0
  },
  {
    "source": "root=$BASHPID; declare +i BASHPID; BASHPID+=9; [[ $BASHPID == \"$root\" ]] && printf same",
    "stdout": "same",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$BASHPID; readonly BASHPID; declare -a BASHPID; printf \"%s:%s:\" \"$?\" \"${BASHPID@a}\"; [[ $BASHPID == \"$root\" ]] && printf same",
    "stdout": "0:air:same",
    "stderr": "",
    "status": 0
  },
  {
    "source": "parent=$PPID; f(){ local -a PPID; printf \"%s:%s:\" \"$?\" \"${PPID@a}\"; }; f; [[ $PPID == \"$parent\" ]] && printf same",
    "stdout": "1:ir:same",
    "stderr": "local: PPID: readonly variable\n",
    "status": 0
  },
  {
    "source": "parent=$PPID; f(){ local -n PPID; printf \"%s:%s:\" \"$?\" \"${PPID@a}\"; }; f; [[ $PPID == \"$parent\" ]] && printf same",
    "stdout": "1:ir:same",
    "stderr": "local: PPID: readonly variable\n",
    "status": 0
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`process identity attributes ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands });
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});

for (const flag of ['a', 'A']) test(`readonly parent PID arrays reject altered identity: -${flag}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = `declare -${flag} PPID; :`;
  const execution = new DurableExecution(source, { fs, commands });
  try {
    await execution.run();
    const snapshot = execution.snapshot();
    assert.doesNotThrow(() => DurableExecution.restore(source, snapshot, { fs, commands }));
    for (const elements of [[], [['0', '2']], [['1', '1']], [['0', '1'], ['1', '1']]]) {
      const state = JSON.parse(snapshot); state.variables.PPID.elements = elements;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
    }
  } finally { await fs.destroy(); }
});
