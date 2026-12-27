import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';
import type { Snapshot } from './machine.js';
// Recorded Bash results omit invocation-specific diagnostic prefixes.
// Filesystem diagnostics use the supplied SafeFS error format.
const cases = [
  {
    "source": "set -- a b; declare -p BASH_ARGC BASH_ARGV; set -- changed; declare -p BASH_ARGC BASH_ARGV",
    "stdout": "declare -a BASH_ARGC=([0]=\"2\")\ndeclare -a BASH_ARGV=([0]=\"b\" [1]=\"a\")\ndeclare -a BASH_ARGC=([0]=\"2\")\ndeclare -a BASH_ARGV=([0]=\"b\" [1]=\"a\")\n",
    "stderr": "",
    "status": 0,
    "stdin": ""
  },
  {
    "source": "f() { declare -p BASH_ARGC BASH_ARGV; }; f a b; declare -p BASH_ARGC BASH_ARGV",
    "stdout": "declare -a BASH_ARGC=()\ndeclare -a BASH_ARGV=()\ndeclare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\n",
    "stderr": "",
    "status": 0,
    "stdin": ""
  },
  {
    "source": "printf \"<%s>\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"; set -- a b; printf \"<%s>\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"",
    "stdout": "<0><><0><>",
    "stderr": "",
    "status": 0,
    "stdin": ""
  },
  {
    "source": "BASH_ARGC=(8); declare -p BASH_ARGC BASH_ARGV; printf after",
    "stdout": "",
    "stderr": "",
    "status": 1,
    "stdin": ""
  },
  {
    "source": "BASH_ARGV=(changed); declare -p BASH_ARGC BASH_ARGV; printf after",
    "stdout": "",
    "stderr": "",
    "status": 1,
    "stdin": ""
  },
  {
    "source": "unset BASH_ARGC BASH_ARGV; declare -p BASH_ARGC BASH_ARGV",
    "stdout": "declare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\n",
    "stderr": "unset: BASH_ARGC: cannot unset\nunset: BASH_ARGV: cannot unset\n",
    "status": 0,
    "stdin": ""
  },
  {
    "source": "f() { local BASH_ARGC=(9); local BASH_ARGV=(override); declare -p BASH_ARGC BASH_ARGV; }; f one two; declare -p BASH_ARGC BASH_ARGV",
    "stdout": "declare -a BASH_ARGC=()\ndeclare -a BASH_ARGV=()\ndeclare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\n",
    "stderr": "f: BASH_ARGC: variable may not be assigned value\nlocal: BASH_ARGC: variable may not be assigned value\nBASH_ARGV: variable may not be assigned value\nlocal: BASH_ARGV: variable may not be assigned value\n",
    "status": 0,
    "stdin": ""
  },
  {
    "source": "set -- a b; : \"$BASH_ARGC\"; set -- changed; declare -p BASH_ARGC BASH_ARGV",
    "stdout": "declare -a BASH_ARGC=([0]=\"2\")\ndeclare -a BASH_ARGV=([0]=\"b\" [1]=\"a\")\n",
    "stderr": "",
    "status": 0,
    "stdin": ""
  },
  {
    "source": "set -- a b; : \"$BASH_ARGV\"; set -- changed; declare -p BASH_ARGC BASH_ARGV",
    "stdout": "declare -a BASH_ARGC=([0]=\"2\")\ndeclare -a BASH_ARGV=([0]=\"b\" [1]=\"a\")\n",
    "stderr": "",
    "status": 0,
    "stdin": ""
  },
  {
    "source": "set -- a b; : \"${BASH_ARGC@a}\"; set -- changed; declare -p BASH_ARGC BASH_ARGV",
    "stdout": "declare -a BASH_ARGC=([0]=\"2\")\ndeclare -a BASH_ARGV=([0]=\"b\" [1]=\"a\")\n",
    "stderr": "",
    "status": 0,
    "stdin": ""
  },
  {
    "source": "set -- a b; : \"${!BASH_ARG@}\"; set -- changed; declare -p BASH_ARGC BASH_ARGV",
    "stdout": "declare -a BASH_ARGC=([0]=\"1\")\ndeclare -a BASH_ARGV=([0]=\"changed\")\n",
    "stderr": "",
    "status": 0,
    "stdin": ""
  },
  {
    "source": "export BASH_ARGC BASH_ARGV; set -- a b; declare -p BASH_ARGC BASH_ARGV",
    "stdout": "declare -ax BASH_ARGC=([0]=\"0\")\ndeclare -ax BASH_ARGV=()\n",
    "stderr": "",
    "status": 0,
    "stdin": ""
  },
  {
    "source": "readonly BASH_ARGC BASH_ARGV; set -- a b; declare -p BASH_ARGC BASH_ARGV",
    "stdout": "declare -ar BASH_ARGC=([0]=\"0\")\ndeclare -ar BASH_ARGV=()\n",
    "stderr": "",
    "status": 0,
    "stdin": ""
  },
  {"source": "set -- root one; shopt -s extdebug; source /dev/stdin; declare -p BASH_ARGC BASH_ARGV", "stdin": "declare -p BASH_ARGC BASH_ARGV; shift; set -- changed; declare -p BASH_ARGC BASH_ARGV\n", "stdout": "declare -a BASH_ARGC=([0]=\"1\" [1]=\"2\")\ndeclare -a BASH_ARGV=([0]=\"/dev/stdin\" [1]=\"one\" [2]=\"root\")\ndeclare -a BASH_ARGC=([0]=\"1\" [1]=\"2\")\ndeclare -a BASH_ARGV=([0]=\"/dev/stdin\" [1]=\"one\" [2]=\"root\")\ndeclare -a BASH_ARGC=([0]=\"2\")\ndeclare -a BASH_ARGV=([0]=\"one\" [1]=\"root\")\n", "stderr": "", "status": 0},
  {"source": "shopt -s extdebug; f() { source /dev/stdin; declare -p BASH_ARGC BASH_ARGV; }; f a b; declare -p BASH_ARGC BASH_ARGV", "stdin": "declare -p BASH_ARGC BASH_ARGV\n", "stdout": "declare -a BASH_ARGC=([0]=\"1\" [1]=\"2\" [2]=\"0\")\ndeclare -a BASH_ARGV=([0]=\"/dev/stdin\" [1]=\"b\" [2]=\"a\")\ndeclare -a BASH_ARGC=([0]=\"2\" [1]=\"0\")\ndeclare -a BASH_ARGV=([0]=\"b\" [1]=\"a\")\ndeclare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\n", "stderr": "", "status": 0},
  {"source": "shopt -s extdebug; f() { g inner; }; g() { shopt -u extdebug; declare -p BASH_ARGC BASH_ARGV; return 7; }; f one two; declare -p BASH_ARGC BASH_ARGV", "stdin": "", "stdout": "declare -a BASH_ARGC=([0]=\"1\" [1]=\"2\" [2]=\"0\")\ndeclare -a BASH_ARGV=([0]=\"inner\" [1]=\"two\" [2]=\"one\")\ndeclare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\n", "stderr": "", "status": 0},
  {"source": "set -- a b; f() { shopt -s extdebug; shift; shopt -u extdebug; g inside; }; g() { shopt -s extdebug; declare -p BASH_ARGC BASH_ARGV; }; f one two; declare -p BASH_ARGC BASH_ARGV", "stdin": "", "stdout": "declare -a BASH_ARGC=([0]=\"2\")\ndeclare -a BASH_ARGV=([0]=\"two\" [1]=\"one\")\ndeclare -a BASH_ARGC=([0]=\"2\")\ndeclare -a BASH_ARGV=([0]=\"two\" [1]=\"one\")\n", "stderr": "", "status": 0},
  {"source": "shopt -s extdebug; f() { (g child); declare -p BASH_ARGC BASH_ARGV; }; g() { declare -p BASH_ARGC BASH_ARGV; }; f a b; declare -p BASH_ARGC BASH_ARGV", "stdin": "", "stdout": "declare -a BASH_ARGC=([0]=\"1\" [1]=\"2\" [2]=\"0\")\ndeclare -a BASH_ARGV=([0]=\"child\" [1]=\"b\" [2]=\"a\")\ndeclare -a BASH_ARGC=([0]=\"2\" [1]=\"0\")\ndeclare -a BASH_ARGV=([0]=\"b\" [1]=\"a\")\ndeclare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\n", "stderr": "", "status": 0},
  {"source": "shopt -s extdebug; f() { printf '<%s>' \"${BASH_ARGV[@]}\"; }; f $'\\377' ''", "stdin": "", "stdout": "<><\ufffd>", "stderr": "", "status": 0, "stdoutBytes": [60, 62, 60, 255, 62]},
  {"source": "set -- a b; shopt -s extdebug; source /dev/stdin; declare -p BASH_ARGC BASH_ARGV", "stdin": "return 7\n", "stdout": "declare -a BASH_ARGC=([0]=\"2\")\ndeclare -a BASH_ARGV=([0]=\"b\" [1]=\"a\")\n", "stderr": "", "status": 0},
  {"source": "set -- root one; source /dev/stdin; declare -p BASH_ARGC BASH_ARGV", "stdin": "declare -p BASH_ARGC BASH_ARGV\n", "stdout": "declare -a BASH_ARGC=([0]=\"1\" [1]=\"2\")\ndeclare -a BASH_ARGV=([0]=\"/dev/stdin\" [1]=\"one\" [2]=\"root\")\ndeclare -a BASH_ARGC=([0]=\"2\")\ndeclare -a BASH_ARGV=([0]=\"one\" [1]=\"root\")\n", "stderr": "", "status": 0},
  {"source": "set -- root one; source /dev/stdin a b; declare -p BASH_ARGC BASH_ARGV", "stdin": "declare -p BASH_ARGC BASH_ARGV\n", "stdout": "declare -a BASH_ARGC=([0]=\"2\")\ndeclare -a BASH_ARGV=([0]=\"b\" [1]=\"a\")\ndeclare -a BASH_ARGC=([0]=\"2\")\ndeclare -a BASH_ARGV=([0]=\"b\" [1]=\"a\")\n", "stderr": "", "status": 0},
  {"source": "declare -p BASH_ARGC BASH_ARGV; source /dev/stdin a b; declare -p BASH_ARGC BASH_ARGV", "stdin": "declare -p BASH_ARGC BASH_ARGV\n", "stdout": "declare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\ndeclare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\ndeclare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\n", "stderr": "", "status": 0},
  {"source": "f() { source /dev/stdin a b; declare -p BASH_ARGC BASH_ARGV; }; f one; declare -p BASH_ARGC BASH_ARGV", "stdin": "declare -p BASH_ARGC BASH_ARGV\n", "stdout": "declare -a BASH_ARGC=()\ndeclare -a BASH_ARGV=()\ndeclare -a BASH_ARGC=()\ndeclare -a BASH_ARGV=()\ndeclare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\n", "stderr": "", "status": 0},
  {"source": "f() { source /dev/stdin; declare -p BASH_ARGC BASH_ARGV; }; f one two; declare -p BASH_ARGC BASH_ARGV", "stdin": "declare -p BASH_ARGC BASH_ARGV\n", "stdout": "declare -a BASH_ARGC=([0]=\"1\")\ndeclare -a BASH_ARGV=([0]=\"/dev/stdin\")\ndeclare -a BASH_ARGC=()\ndeclare -a BASH_ARGV=()\ndeclare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\n", "stderr": "", "status": 0},
  {"source": "f() { declare -p BASH_ARGC BASH_ARGV; source /dev/stdin; }; f one two; declare -p BASH_ARGC BASH_ARGV", "stdin": "declare -p BASH_ARGC BASH_ARGV\n", "stdout": "declare -a BASH_ARGC=()\ndeclare -a BASH_ARGV=()\ndeclare -a BASH_ARGC=([0]=\"1\")\ndeclare -a BASH_ARGV=([0]=\"/dev/stdin\")\ndeclare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\n", "stderr": "", "status": 0},
  {"source": "f() { source /dev/stdin; }; f one two; declare -p BASH_ARGC BASH_ARGV", "stdin": "shopt -s extdebug; declare -p BASH_ARGC BASH_ARGV\n", "stdout": "declare -a BASH_ARGC=([0]=\"2\" [1]=\"1\")\ndeclare -a BASH_ARGV=([0]=\"two\" [1]=\"one\" [2]=\"/dev/stdin\")\ndeclare -a BASH_ARGC=([0]=\"1\")\ndeclare -a BASH_ARGV=([0]=\"/dev/stdin\")\n", "stderr": "", "status": 0},
  {"source": "source /dev/stdin; declare -p BASH_ARGC BASH_ARGV", "stdin": "shopt -s extdebug; declare -p BASH_ARGC BASH_ARGV\n", "stdout": "declare -a BASH_ARGC=([0]=\"1\" [1]=\"0\")\ndeclare -a BASH_ARGV=([0]=\"/dev/stdin\")\ndeclare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\n", "stderr": "", "status": 0}
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`argument stack ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(),
    { name: 'false', execute: () => ({ exitCode: 1 }) }, { name: 'true', execute: () => ({ exitCode: 0 }) }]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, stdin: fixture.stdin, argv0: 'bash' });
    for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    if ('stdoutBytes' in fixture) assert.deepEqual(Array.from(execution.result.stdout), fixture.stdoutBytes);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout, fixture.source);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr, fixture.source);
    assert.equal(execution.result.exitCode, fixture.status, fixture.source);
  } finally { await fs.destroy(); }
});

test('argument-stack snapshots reject inconsistent lazy values and call counts', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'set -- root; shopt -s extdebug; f() { :; }; f one two';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    const initial = execution.snapshot();
    for (const mutation of ['read-null', 'unread-elements', 'missing-peer', 'different-values', 'unassigned']) {
      const state = JSON.parse(initial);
      if (mutation === 'read-null') state.variables.BASH_ARGC.argumentStack.read = true;
      if (mutation === 'unread-elements') state.variables.BASH_ARGV.elements = [['0', 'forged']];
      if (mutation === 'missing-peer') delete state.variables.BASH_ARGV.argumentStack;
      if (mutation === 'different-values') state.variables.BASH_ARGV.argumentStack.values = ['forged'];
      if (mutation === 'unassigned') state.variables.BASH_ARGC.unassigned = true;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
    let checked = false;
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      const state = JSON.parse(execution.snapshot()) as Snapshot;
      if (!checked && state.frames.some(frame => frame.kind === 'call' && frame.argumentCount === 2)) {
        for (const mutation of ['count', 'missing-count', 'stack-count', 'stack-value', 'stack-key']) {
          const forged = JSON.parse(execution.snapshot());
          const frame = forged.frames.find((frame: { kind: string }) => frame.kind === 'call');
          if (mutation === 'count') frame.argumentCount = 3;
          if (mutation === 'missing-count') delete frame.argumentCount;
          if (mutation === 'stack-count') forged.variables.BASH_ARGC.elements[0][1] = '3';
          if (mutation === 'stack-value') forged.variables.BASH_ARGV.elements[0][1] = 'forged';
          if (mutation === 'stack-key') forged.variables.BASH_ARGV.elements[0][0] = '9';
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands }), /snapshot/i, mutation);
        }
        checked = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(checked, true); assert.equal(execution.executionState, 'finished');
  } finally { await fs.destroy(); }
});
