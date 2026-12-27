import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';
// Recorded Bash results. Native diagnostic prefixes depend on the invocation.
const cases = [
  {"source": "printf before; printf \"<%s>\" ${x[}; printf after", "stdout": "before", "stderr": "/bin/bash: line 1: ${x[}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" \"${x[}\"; printf after", "stdout": "before", "stderr": "/bin/bash: line 1: bad substitution: no closing `}' in \"${x[}\"\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" ${x[0}; printf after", "stdout": "before", "stderr": "/bin/bash: line 1: ${x[0}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" \"${x[0}\"; printf after", "stdout": "before", "stderr": "/bin/bash: line 1: bad substitution: no closing `}' in \"${x[0}\"\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" ${x[0:-a}; printf after", "stdout": "before", "stderr": "/bin/bash: line 1: ${x[0:-a}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" \"${x[0:-a}\"; printf after", "stdout": "before", "stderr": "/bin/bash: line 1: bad substitution: no closing `}' in \"${x[0:-a}\"\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" ${x[$(printf effect 1>&2)}; printf after", "stdout": "before", "stderr": "/bin/bash: line 1: ${x[$(printf effect 1>&2)}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" \"${x[$(printf effect 1>&2)}\"; printf after", "stdout": "before", "stderr": "/bin/bash: line 1: bad substitution: no closing `}' in \"${x[$(printf effect 1>&2)}\"\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" ${x[${y}}; printf after", "stdout": "before", "stderr": "/bin/bash: line 1: ${x[${y}}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" \"${x[${y}}\"; printf after", "stdout": "before", "stderr": "/bin/bash: line 1: bad substitution: no closing `}' in \"${x[${y}}\"\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" ${x[\"key\"}; printf after", "stdout": "before", "stderr": "/bin/bash: line 1: ${x[\"key\"}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" \"${x[\"key\"}\"; printf after", "stdout": "before", "stderr": "/bin/bash: line 1: bad substitution: no closing `}' in \"${x[\"key\"}\"\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" ${x[0]}; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "printf before; printf \"<%s>\" \"${x[0]}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "printf before; printf \"%s\" \"$(printf side 1>&2)${x[}\"; printf after", "stdout": "before", "stderr": "/bin/bash: line 1: bad substitution: no closing `}' in \"$(printf side 1>&2)${x[}\"\n", "status": 1},
  {"source": "printf before; printf \"%s\" \"$(printf side 1>&2)\" \"${x[}\"; printf after", "stdout": "before", "stderr": "side/bin/bash: line 1: bad substitution: no closing `}' in \"${x[}\"\n", "status": 1},
  {"source": "printf before; printf \"%s\" $(printf side 1>&2)${x[}; printf after", "stdout": "before", "stderr": "side/bin/bash: line 1: $(printf side 1>&2)${x[}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"%s\" \"prefix${x[}suffix\"; printf after", "stdout": "before", "stderr": "/bin/bash: line 1: bad substitution: no closing `}' in \"prefix${x[}suffix\"\n", "status": 1},
  {"source": "x=ready; printf before; printf \"%s\" \"${x:-${y[}}\"; printf after", "stdout": "before", "stderr": "/bin/bash: line 1: bad substitution: no closing `}' in ${x:-${y[}}\n", "status": 1},
  {"source": "printf before; printf \"%s\" \"${x:-${y[}}\"; printf after", "stdout": "before", "stderr": "/bin/bash: line 1: bad substitution: no closing `}' in ${x:-${y[}}\n", "status": 1},
  {"source": "printf \"[%s]\" \"$(printf before; printf \"%s\" \"${x[}\")\"; printf after", "stdout": "[before]after", "stderr": "/bin/bash: line 1: bad substitution: no closing `}' in \"${x[}\"\n", "status": 0},
  {"source": "declare -A x=([\"}\"]=ok); printf \"%s\" \"${x[}]}\"", "stdout": "ok", "stderr": "", "status": 0},
  {"source": "f(){ printf \"%s\" \"$(printf untouched)${x[}\"; }; declare -f f", "stdout": "f () \n{ \n    printf \"%s\" \"$(printf untouched)${x[}\"\n}\n", "stderr": "", "status": 0},
  {"source": "f(){ printf \"%s\" \"$(printf untouched)\" \"${x[}\"; }; declare -f f", "stdout": "f () \n{ \n    printf \"%s\" \"$(printf untouched)\" \"${x[}\"\n}\n", "stderr": "", "status": 0},
  {"source": "shopt -s expand_aliases\nalias lit=\"printf alias\"\nf(){ printf \"%s\" \"$(lit)${x[}\"; }; declare -f f", "stdout": "f () \n{ \n    printf \"%s\" \"$(lit)${x[}\"\n}\n", "stderr": "", "status": 0},
  {"source": "shopt -s expand_aliases\nalias broken='printf \"%s\" \"${x[}\"'\nprintf before\nbroken\nprintf after", "stdout": "beforeafter", "stderr": "/bin/bash: line 4: bad substitution: no closing `}' in \"${x[}\"\n", "status": 0},
  {"source": "printf before; printf \"%s\" \"${x[}\"suffix$(printf side 1>&2); printf after", "stdout": "before", "stderr": "/bin/bash: line 1: bad substitution: no closing `}' in \"${x[}\"suffix$(printf side 1>&2)\n", "status": 1},
  {"source": "printf before; printf used <<EOF\n${x[}\nEOF\nprintf after", "stdout": "beforeafter", "stderr": "/bin/bash: line 1: ${x[}\n: bad substitution\n", "status": 0},
  {"source": "printf before; printf used <<EOF\n${x!bad}\nEOF\nprintf after", "stdout": "beforeafter", "stderr": "/bin/bash: line 1: ${x!bad}\n: bad substitution\n", "status": 0},
  {"source": "set -e; printf before; printf \"%s\" \"${x[}\"; printf after\nprintf next", "stdout": "before", "stderr": "/bin/bash: line 1: bad substitution: no closing `}' in \"${x[}\"\n", "status": 1},
  {"source": "set -e; f(){ printf before; printf \"%s\" \"${x[}\"; printf after; }; f || printf recovered\nprintf next", "stdout": "before", "stderr": "environment: line 1: bad substitution: no closing `}' in \"${x[}\"\n", "status": 1},
  {"source": "set -e; eval 'printf before; printf \"%s\" \"${x[}\"; printf after' || printf recovered\nprintf next", "stdout": "beforerecoverednext", "stderr": "/bin/bash: line 1: bad substitution: no closing `}' in \"${x[}\"\n", "status": 0},
  {"source": "eval 'printf before; printf \"%s\" \"${x[}\"; printf after'; printf outer\nprintf next", "stdout": "beforeouternext", "stderr": "/bin/bash: line 1: bad substitution: no closing `}' in \"${x[}\"\n", "status": 0},
  {"source": "printf before; printf used <<EOF; printf sibling\n${x!bad}\nEOF\nprintf next", "stdout": "beforenext", "stderr": "/bin/bash: line 1: ${x!bad}\n: bad substitution\n", "status": 0},
  {"source": "set -e; printf before; printf used <<EOF; printf sibling\n${x!bad}\nEOF\nprintf next", "stdout": "before", "stderr": "/bin/bash: line 1: ${x!bad}\n: bad substitution\n", "status": 1},
  {"source": "set -e; printf before; printf used <<EOF || printf recovered\n${x!bad}\nEOF\nprintf next", "stdout": "before", "stderr": "/bin/bash: line 1: ${x!bad}\n: bad substitution\n", "status": 1},
  {"source": "printf before; ! printf used <<EOF; printf \"status=%s\" \"$?\"\n${x!bad}\nEOF\nprintf next", "stdout": "beforenext", "stderr": "/bin/bash: line 1: ${x!bad}\n: bad substitution\n", "status": 0},
  {"source": "(printf before; printf \"%s\" \"${x[}\"; printf after)\nprintf next", "stdout": "beforenext", "stderr": "/bin/bash: line 1: bad substitution: no closing `}' in \"${x[}\"\n", "status": 0},
  {"source": "printf before; trap 'printf trap; printf \"%s\" \"${x[}\"; printf after' EXIT; exit 4", "stdout": "beforetrap", "stderr": "/bin/bash: line 1: bad substitution: no closing `}' in \"${x[}\"\n", "status": 4},
  {"source": "printf before; printf \"%s\" \"${x!bad}\"\nprintf next", "stdout": "beforenext", "stderr": "/bin/bash: line 1: ${x!bad}: bad substitution\n", "status": 0},
  {"source": "x=abc; printf before; printf \"%s\" \"${x@Z}\"\nprintf next", "stdout": "before", "stderr": "/bin/bash: line 1: ${x@Z}: bad substitution\n", "status": 127},
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`unclosed parameter subscript ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands });
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(execution.result.exitCode, fixture.status);
    const stderr = new TextDecoder().decode(execution.result.stderr);
    if (fixture.stderr) {
      assert.match(stderr, /bad substitution/);
      assert.equal(stderr.split('bad substitution').length, 2);
      assert.equal(stderr.startsWith('side'), fixture.stderr.startsWith('side'));
    } else assert.equal(stderr, '');
  } finally { await fs.destroy(); }
});

test('restore rejects converting a fatal transform into a discarded input line', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'x=value; : "${x@Z}"\n: next';
  try {
    const execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 100; count++) {
      if ((await execution.step()).kind === 'before-unwind') break;
    }
    const state = JSON.parse(execution.snapshot());
    const frame = state.frames.at(-1);
    assert.equal(frame.kind, 'unwind');
    Object.assign(frame, { action: 'discard', status: 1, target: 0 });
    state.status = 1;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
  } finally { await fs.destroy(); }
});
