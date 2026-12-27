import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';
// Recorded Bash results omit invocation-specific diagnostic prefixes.
// Filesystem diagnostics use the supplied SafeFS error format.
const cases = [
  {
    "source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; f",
    "stdout": "FR",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; declare +ft f; f",
    "stdout": "FR",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; declare -f f",
    "stdout": "f () \n{ \n    printf F\n}\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; declare -F f",
    "stdout": "f\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; declare -F",
    "stdout": "declare -ft f\ndeclare -f g\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; declare -ft",
    "stdout": "f () \n{ \n    printf F\n}\ndeclare -ft f\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; declare -p -f f",
    "stdout": "f () \n{ \n    printf F\n}\ndeclare -ft f\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; export -f f; readonly -f f; declare -f f",
    "stdout": "f () \n{ \n    printf F\n}\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; f() { printf replacement; }; f; declare -F",
    "stdout": "replacementRdeclare -ft f\ndeclare -f g\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft absent; printf \"A:%s\" \"$?\"",
    "stdout": "A:1",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f missing g; f; g; printf \"A:%s\" \"$?\"",
    "stdout": "FRGRA:0",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; (f); printf after",
    "stdout": "Fafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; x=$(f); printf \"<%s>\" \"$x\"",
    "stdout": "<F>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; f | while read -n 1 x; do printf \"%s\" \"$x\"; done",
    "stdout": "F",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; f() { g; }; f",
    "stdout": "GR",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; f() { set +T; g; }; f",
    "stdout": "GR",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; g() { declare +ft f; f; }; g; f",
    "stdout": "FFR",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; trap -p RETURN; f; trap -p RETURN",
    "stdout": "trap -- 'printf R' RETURN\nFRtrap -- 'printf R' RETURN\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; unset -f f; f() { printf new; }; f",
    "stdout": "new",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; declare -f +t f; f",
    "stdout": "F",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; declare -ft +t f; f",
    "stdout": "F",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; readonly -f f; declare -ft f; f; declare -pf f",
    "stdout": "FRf () \n{ \n    printf F\n}\ndeclare -frt f\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ftx f; declare -ft",
    "stdout": "f () \n{ \n    printf F\n}\ndeclare -ftx f\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; declare -pF f",
    "stdout": "declare -ft f\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; declare -ft g; declare -f +t f; declare -ft",
    "stdout": "g () \n{ \n    printf G\n}\ndeclare -ft g\n",
    "stderr": "",
    "status": 0
  },
{"source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -Ft f; declare -F; f", "stdout": "declare -ft f\ndeclare -f g\nFR", "stderr": "", "status": 0},
{"source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; typeset -ft f; typeset -f +t f; f", "stdout": "F", "stderr": "", "status": 0},
{"source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; readonly -f f; declare -f +t f; f; declare -pf f", "stdout": "Ff () \n{ \n    printf F\n}\ndeclare -fr f\n", "stderr": "", "status": 0},
{"source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; declare -ftx g; declare -ftx", "stdout": "f () \n{ \n    printf F\n}\ndeclare -ft f\ng () \n{ \n    printf G\n}\ndeclare -ftx g\n", "stderr": "", "status": 0},
{"source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; declare -fx g; declare -ftx", "stdout": "f () \n{ \n    printf F\n}\ndeclare -ft f\ng () \n{ \n    printf G\n}\ndeclare -fx g\n", "stderr": "", "status": 0},
{"source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; declare -f +t f; declare -pF f", "stdout": "declare -f f\n", "stderr": "", "status": 0},
{"source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; declare -f +t -t f; f", "stdout": "F", "stderr": "", "status": 0},
{"source": "trap 'printf R' RETURN; f() { printf F; }; g() { printf G; }; declare -ft f; declare -ft +t f; declare -F", "stdout": "declare -f f\ndeclare -f g\n", "stderr": "", "status": 0}
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`function trace ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(),
    { name: 'false', execute: () => ({ exitCode: 1 }) }, { name: 'true', execute: () => ({ exitCode: 0 }) }]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, stdin: '' });
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout, fixture.source);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr, fixture.source);
    assert.equal(execution.result.exitCode, fixture.status, fixture.source);
  } finally { await fs.destroy(); }
});

test('function trace snapshots reject invalid definition and selected-call attributes', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'f() { :; }; declare -ft f; f';
  try {
    const execution = new DurableExecution(source, { fs, commands });
    let entered = false;
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'function-enter') { entered = true; break; }
    assert.equal(entered, true);
    const checkpoint = execution.snapshot();
    for (const mutation of ['missing', 'definition', 'selected']) {
      const state = JSON.parse(checkpoint);
      if (mutation === 'missing') delete state.functions[0].traced;
      if (mutation === 'definition') state.functions[0].traced = 'yes';
      if (mutation === 'selected') state.frames.at(-1).traced = 1;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
    }
    const restored = DurableExecution.restore(source, checkpoint, { fs, commands });
    await restored.run();
    assert.equal(restored.executionState, 'finished');
    assert.equal(restored.result.exitCode, 0);
  } finally { await fs.destroy(); }
});
