import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';
// Recorded Bash results omit invocation-specific diagnostic prefixes.
// Filesystem diagnostics use the supplied SafeFS error format.
const cases = [
  {
    "source": "declare -t x=hello; declare -p x",
    "stdout": "declare -t x=\"hello\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -t x=hello; declare +t x; declare -p x",
    "stdout": "declare -- x=\"hello\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -t x; declare -p x; printf \"<%s>\" \"$x\"",
    "stdout": "declare -t x\n<>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -t x=hello; declare -pt",
    "stdout": "declare -t x=\"hello\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -t x=hello; unset x; x=new; declare -p x",
    "stdout": "declare -- x=\"new\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -t x=hello; x=new; declare -p x",
    "stdout": "declare -t x=\"new\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -t x=hello; f() { local x=inner; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"inner\"\ndeclare -t x=\"hello\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -t x=hello; f() { local -I x; declare -p x; }; f; declare -p x",
    "stdout": "declare -t x=\"hello\"\ndeclare -t x=\"hello\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -t x=hello; f() { local -t x=inner; declare -p x; }; f; declare -p x",
    "stdout": "declare -t x=\"inner\"\ndeclare -t x=\"hello\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -rt x=hello; declare +t x; declare -p x",
    "stdout": "declare -r x=\"hello\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -at a=(one two); declare -p a",
    "stdout": "declare -at a=([0]=\"one\" [1]=\"two\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A -t a=([k]=v); declare -p a",
    "stdout": "declare -At a=([k]=\"v\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -nt n=x; x=hello; declare -p n",
    "stdout": "declare -nt n=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -t x=hello; f() { local x=inner; declare -gt x=global; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"inner\"\ndeclare -t x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -t x=hello; export x; export -p | while IFS= read -r line; do case \"$line\" in \"declare -tx x=\"*) printf \"%s\\n\" \"$line\";; esac; done",
    "stdout": "declare -tx x=\"hello\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -t x=hello; (declare +t x; declare -p x); declare -p x",
    "stdout": "declare -- x=\"hello\"\ndeclare -t x=\"hello\"\n",
    "stderr": "",
    "status": 0
  },
{"source": "declare -t x=hello; printf \"<%s>:%s\" \"${x@a}\" \"${x@A}\"", "stdout": "<t>:declare -t x='hello'", "stderr": "", "status": 0},
{"source": "declare -at a=(one); printf \"<%s>:%s\" \"${a@a}\" \"${a@A}\"", "stdout": "<at>:declare -at a='one'", "stderr": "", "status": 0},
{"source": "declare -t x=outer; f() { local -t x=inner; unset x; declare -p x; }; f; declare -p x", "stdout": "declare -- x\ndeclare -t x=\"outer\"\n", "stderr": "", "status": 0},
{"source": "shopt -s localvar_unset; declare -t x=outer; f() { local -t x=inner; g; declare -p x; }; g() { unset x; declare -p x; }; f; declare -p x", "stdout": "declare -- x\ndeclare -- x\ndeclare -t x=\"outer\"\n", "stderr": "", "status": 0},
{"source": "declare -t x=outer; f() { declare -p x; }; x=temp f; declare -p x", "stdout": "declare -x x=\"temp\"\ndeclare -t x=\"outer\"\n", "stderr": "", "status": 0},
{"source": "declare -t x=outer; f() { local x=inner; declare -g +t x; declare -p x; }; f; declare -p x", "stdout": "declare -- x=\"inner\"\ndeclare -- x=\"outer\"\n", "stderr": "", "status": 0},
{"source": "declare -t x=outer; f() { local x=inner; declare -gi x=3; }; f; declare -p x", "stdout": "declare -it x=\"3\"\n", "stderr": "", "status": 0},
{"source": "declare -t x=hello; declare -pt", "stdout": "declare -t x=\"hello\"\n", "stderr": "", "status": 0},
{"source": "declare -t x; read x; declare -p x", "stdout": "declare -t x=\"value\"\n", "stderr": "", "status": 0},
{"source": "declare -t x; for x in a; do declare -p x; done", "stdout": "declare -t x=\"a\"\n", "stderr": "", "status": 0},
{"source": "declare -it x=3; ((x++)); declare -p x", "stdout": "declare -it x=\"4\"\n", "stderr": "", "status": 0},
{"source": "declare -t x=outer; x=temp eval 'declare -p x'; declare -p x", "stdout": "declare -x x=\"temp\"\ndeclare -t x=\"outer\"\n", "stderr": "", "status": 0, "stdin": "value\n"},
{"source": "declare -t x=outer; x=temp source /dev/stdin; declare -p x", "stdout": "declare -x x=\"temp\"\ndeclare -t x=\"outer\"\n", "stderr": "", "status": 0, "stdin": "declare -p x\n"},
{"source": "declare -t x=outer; cb() { declare -p x; }; x=temp mapfile -C cb -c 1 a; declare -p x", "stdout": "declare -x x=\"temp\"\ndeclare -t x=\"outer\"\n", "stderr": "", "status": 0, "stdin": "value\n"},
{"source": "declare -t x=outer; x=temp declare -p x; declare -p x", "stdout": "declare -x x=\"temp\"\ndeclare -t x=\"outer\"\n", "stderr": "", "status": 0, "stdin": "value\n"},
{"source": "declare -t x=outer; x=temp read x; declare -p x", "stdout": "declare -t x=\"outer\"\n", "stderr": "", "status": 0, "stdin": "value\n"},
{"source": "declare -aitx a=(1 2); readonly a; printf \"%s|%s\" \"${a[@]@a}\" \"${a[@]@A}\"", "stdout": "airtx|airtxdeclare|-airtxa=([0]=\"1\" [1]=\"2\")|", "stderr": "", "status": 0, "stdin": "value\n"},
{"source": "declare -t x=outer; f() { local x=inner; declare -g +t x; declare -gi x=3; }; f; declare -p x", "stdout": "declare -i x=\"3\"\n", "stderr": "", "status": 0, "stdin": "value\n"},
{"source": "declare -t x=outer; f() { local x=inner; declare -g x=new; }; f; declare -p x", "stdout": "declare -t x=\"new\"\n", "stderr": "", "status": 0, "stdin": "value\n"},
{"source": "declare -t x=outer; f() { shopt -s localvar_inherit; local x; declare -p x; }; f; declare -p x", "stdout": "declare -t x=\"outer\"\ndeclare -t x=\"outer\"\n", "stderr": "", "status": 0},
{"source": "declare -t x=outer; f() { local x=inner; g; declare -p x; }; g() { declare -g +t x; declare -gi x=7; }; f; declare -p x", "stdout": "declare -- x=\"inner\"\ndeclare -i x=\"7\"\n", "stderr": "", "status": 0},
{"source": "declare -t x=outer; f() { local -t x=inner; (unset x; declare -p x); declare -p x; }; f; declare -p x", "stdout": "declare -- x\ndeclare -t x=\"inner\"\ndeclare -t x=\"outer\"\n", "stderr": "", "status": 0},
{"source": "declare -t x=outer; printf -v x changed; declare -p x", "stdout": "declare -t x=\"changed\"\n", "stderr": "", "status": 0},
{"source": "declare -t x=outer; declare -n ref=x; declare -t ref; declare -p ref x; declare +t ref; declare -p ref x", "stdout": "declare -n ref=\"x\"\ndeclare -t x=\"outer\"\ndeclare -n ref=\"x\"\ndeclare -- x=\"outer\"\n", "stderr": "", "status": 0},
{"source": "declare -nt ref=x; x=hello; printf \"%s|%s\" \"${ref@a}\" \"${ref@A}\"", "stdout": "|x='hello'", "stderr": "", "status": 0},
{"source": "declare -t x=outer; f() { local x=inner; export -n x; declare -g -x x=global; }; f; declare -p x", "stdout": "declare -tx x=\"global\"\n", "stderr": "", "status": 0},
{"source": "declare -n ref=x; declare -t ref; declare -p ref x", "stdout": "declare -n ref=\"x\"\ndeclare -t x\n", "stderr": "", "status": 0},
{"source": "declare -n ref=x; declare -nt ref; declare -p ref x", "stdout": "declare -nt ref=\"x\"\n", "stderr": "declare: x: not found\n", "status": 1},
{"source": "declare -nt ref=x; declare +t ref; declare -p ref", "stdout": "declare -nt ref=\"x\"\n", "stderr": "", "status": 0},
{"source": "declare -n ref=x; declare -t ref=value; declare -p ref x", "stdout": "declare -n ref=\"x\"\ndeclare -t x=\"value\"\n", "stderr": "", "status": 0},
{"source": "declare -n ref=\"a[2]\"; declare -t ref=value; declare -p ref a", "stdout": "declare -n ref=\"a[2]\"\ndeclare -at a=([2]=\"value\")\n", "stderr": "", "status": 0},
{"source": "declare -n ref=x; f() { local x=inner; declare -gt ref=global; declare -p x; }; f; declare -p ref x", "stdout": "declare -- x=\"inner\"\ndeclare -n ref=\"x\"\ndeclare -t x=\"global\"\n", "stderr": "", "status": 0},
{"source": "declare -n ref=x; f() { local -t ref=local; declare -p ref x; }; f; declare -p ref x", "stdout": "declare -t ref=\"local\"\ndeclare -n ref=\"x\"\n", "stderr": "declare: x: not found\ndeclare: x: not found\n", "status": 1},
{"source": "declare -nt ref=x; declare -n +t ref; declare -p ref", "stdout": "declare -n ref=\"x\"\n", "stderr": "", "status": 0}
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`variable trace ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(),
    { name: 'false', execute: () => ({ exitCode: 1 }) }, { name: 'true', execute: () => ({ exitCode: 0 }) }]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, stdin: 'stdin' in fixture ? fixture.stdin : 'value\n' });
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

test('variable trace snapshots reject malformed attributes and scoped metadata', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'declare -t x=outer; f() { local x=inner; declare -gi x=3; : "${x@a}" "${x@A}"; }; f';
  const checked = new Set<string>();
  try {
    const execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      const checkpoint = execution.snapshot(), saved = JSON.parse(checkpoint);
      const reject = (name: string, mutate: (state: typeof saved) => void): void => {
        if (checked.has(name)) return;
        const state = JSON.parse(checkpoint); mutate(state);
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, name);
        checked.add(name);
      };
      reject('missing inventory', state => { delete state.tracedVariables; });
      reject('duplicate inventory', state => { state.tracedVariables = ['x', 'x']; });
      reject('invalid name', state => { state.tracedVariables = ['x-y']; });
      const local = saved.frames.findIndex((frame: { locals?: Record<string, unknown> }) => frame.locals?.x);
      if (local >= 0) reject('local metadata', state => { delete state.frames[local].locals.x.traced; });
      if (saved.globalWrites.x) reject('global metadata', state => { state.globalWrites.x.traced = 'yes'; });
      const parameter = saved.frames.findIndex((frame: { kind: string; phase: string; operands?: unknown }) => frame.kind === 'parameter' && frame.phase === 'transform' && frame.operands);
      if (parameter >= 0) for (const flags of ['tt', 'xt', 'aAt', 'zt', 'ti']) {
        const declaration = saved.frames[parameter].declaration;
        reject(`${declaration ? 'declaration' : 'operand'} ${flags}`, state => {
          if (declaration) state.frames[parameter].declaration.attributes = flags;
          else state.frames[parameter].operands = [flags];
        });
      }
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(checked.size, 15);
  } finally { await fs.destroy(); }
});
