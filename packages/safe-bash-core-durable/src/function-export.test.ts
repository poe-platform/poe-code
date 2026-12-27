import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded native Bash outcomes; maintained tests do not start native processes.
const fixtures = [
  {
    "source": "f(){ :; }; export -f f; export -pf",
    "stdout": "f () \n{ \n    :\n}\ndeclare -fx f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; export -f f; declare -f f; declare -F f; declare -Fp f",
    "stdout": "f () \n{ \n    :\n}\nf\ndeclare -fx f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; declare -fx f; export -pf; declare +x -f f; export -pf; declare -fp f",
    "stdout": "f () \n{ \n    :\n}\ndeclare -fx f\nf () \n{ \n    :\n}\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; g(){ : g; }; export -f f; declare -fx; declare -Fx",
    "stdout": "f () \n{ \n    :\n}\ndeclare -fx f\ndeclare -fx f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; g(){ : g; }; export -f f; declare +x -f; declare +x -F",
    "stdout": "f () \n{ \n    :\n}\ndeclare -fx f\ng () \n{ \n    : g\n}\ndeclare -fx f\ndeclare -f g\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; export -f f; export -nf f; export -pf; declare -fp f",
    "stdout": "f () \n{ \n    :\n}\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; export -f f; export -nf; export -pf",
    "stdout": "f () \n{ \n    :\n}\ndeclare -fx f\nf () \n{ \n    :\n}\ndeclare -fx f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; export -f missing f other; printf \"<%s>\\n\" \"$?\"; export -pf",
    "stdout": "<1>\nf () \n{ \n    :\n}\ndeclare -fx f\n",
    "status": 0,
    "diagnostic": "not a function"
  },
  {
    "source": "f(){ :; }; export -nf missing; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<1>\n",
    "status": 0,
    "diagnostic": "not a function"
  },
  {
    "source": "f(){ :; }; declare -fx missing f; printf \"<%s>\\n\" \"$?\"; export -pf",
    "stdout": "<1>\nf () \n{ \n    :\n}\ndeclare -fx f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; declare -fxp f; export -pf",
    "stdout": "f () \n{ \n    :\n}\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; declare -Fxp f; export -pf",
    "stdout": "declare -f f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; export -f f; declare +x -pf f; export -pf",
    "stdout": "f () \n{ \n    :\n}\ndeclare -fx f\nf () \n{ \n    :\n}\ndeclare -fx f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; export -f f; f(){ : new; }; export -pf; unset -f f; export -pf; f(){ : final; }; export -pf",
    "stdout": "f () \n{ \n    : new\n}\ndeclare -fx f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f=variable; f(){ :; }; export -f f; export -p f; export -nf f; declare -p f; declare -fp f",
    "stdout": "declare -x f=\"variable\"\nf () \n{ \n    :\n}\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; export -f f; f=variable; unset f; export -pf; unset f; export -pf",
    "stdout": "f () \n{ \n    :\n}\ndeclare -fx f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; export -f f; (export -nf f; export -pf); export -pf",
    "stdout": "f () \n{ \n    :\n}\ndeclare -fx f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; export -f f; x=$(export -nf f; export -pf); printf \"<%s>\\n\" \"$x\"; export -pf",
    "stdout": "<>\nf () \n{ \n    :\n}\ndeclare -fx f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; export -f f; declare -fx -- f=bad; printf \"<%s>\\n\" \"$?\"; export -pf",
    "stdout": "<1>\nf () \n{ \n    :\n}\ndeclare -fx f\n",
    "status": 0,
    "diagnostic": "make functions"
  },
  {
    "source": "f(){ :; }; export -fn f=bad; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<1>\n",
    "status": 0,
    "diagnostic": "not a function"
  },
  {
    "source": "f(){ :; }; export -f -n -p f; printf \"<%s>\\n\" \"$?\"; export -pf",
    "stdout": "<0>\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; export -f f; declare -f +x f; declare -F; export -pf",
    "stdout": "declare -f f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; declare -xf f; declare -F; declare -p -f f",
    "stdout": "declare -fx f\nf () \n{ \n    :\n}\ndeclare -fx f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; declare -fx +x f; declare -f f; export -pf",
    "stdout": "f () \n{ \n    :\n}\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; declare +x -fx f; declare -f f; export -pf",
    "stdout": "f () \n{ \n    :\n}\n",
    "status": 0,
    "diagnostic": null
  }
];

for (const fixture of fixtures) test('function export restores native listing and mutation behavior: ' + fixture.source, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'printf', execute: async context => {
    assert.equal(context.args[0], '<%s>\\n');
    await context.stdout.write(new TextEncoder().encode(context.args.slice(1).map(arg => '<' + arg + '>\n').join('')));
    return { exitCode: 0 };
  } }]);
  let execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    if (fixture.diagnostic) assert.ok(new TextDecoder().decode(execution.result.stderr).includes(fixture.diagnostic));
    else assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});
