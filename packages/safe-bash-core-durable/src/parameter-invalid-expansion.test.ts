import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';
// Recorded Bash results. Native diagnostic prefixes depend on the invocation.
const cases = [
  {"source": "printf before; printf \"<%s>\" \"${}\"; printf after", "stdout": "before", "stderr": "${}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" \"${%}\"; printf after", "stdout": "before", "stderr": "${%}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" \"${ x}\"; printf after", "stdout": "before", "stderr": "${ x}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" \"${x!bad}\"; printf after", "stdout": "before", "stderr": "${x!bad}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" \"${x.bad}\"; printf after", "stdout": "before", "stderr": "${x.bad}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" \"${!pre_*:1}\"; printf after", "stdout": "before", "stderr": "${!pre_*:1}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" \"${#+}\"; printf after", "stdout": "before", "stderr": "${#+}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" \"${#=}\"; printf after", "stdout": "before", "stderr": "${#=}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" \"${#%}\"; printf after", "stdout": "before", "stderr": "${#%}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" \"${#x:-fallback}\"; printf after", "stdout": "before", "stderr": "${#x:-fallback}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" \"${#x:1}\"; printf after", "stdout": "before", "stderr": "${#x:1}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" \"${#x@Q}\"; printf after", "stdout": "before", "stderr": "${#x@Q}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" \"${x[]}\"; printf after", "stdout": "before", "stderr": "${x[]}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" \"${x!$(printf effect 1>&2)}\"; printf after", "stdout": "before", "stderr": "${x!$(printf effect 1>&2)}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" \"${#x[$(printf 0)]:-bad}\"; printf after", "stdout": "before", "stderr": "${#x[$(printf 0)]:-bad}: bad substitution\n", "status": 1},
  {"source": "x=ready; printf before; printf \"<%s>\" \"${x:-${bad!suffix}}\"; printf after", "stdout": "before<ready>after", "stderr": "", "status": 0},
  {"source": "printf before; printf \"<%s>\" \"${x:-${bad!suffix}}\"; printf after", "stdout": "before", "stderr": "${bad!suffix}: bad substitution\n", "status": 1},
  {"source": "trap \"printf exit\" EXIT; printf before; printf \"%s\" \"${bad!suffix}\"; printf after", "stdout": "beforeexit", "stderr": "${bad!suffix}: bad substitution\n", "status": 1},
  {"source": "f(){ printf \"%s\" \"${bad!suffix}\"; }; printf before; f; printf after", "stdout": "before", "stderr": "${bad!suffix}: bad substitution\n", "status": 1},
  {"source": "printf \"<%s>\" \"$(printf before; printf \"%s\" \"${bad!suffix}\"; printf after)\"; printf after", "stdout": "<before>after", "stderr": "${bad!suffix}: bad substitution\n", "status": 0},
  {"source": "printf before; printf \"%s\" \"${#x:-default}\"; printf after", "stdout": "before", "stderr": "${#x:-default}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"%s\" \"${#x+yes}\"; printf after", "stdout": "before", "stderr": "${#x+yes}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"%s\" \"${#x=bad}\"; printf after", "stdout": "before", "stderr": "${#x=bad}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"%s\" \"${#x?bad}\"; printf after", "stdout": "before", "stderr": "${#x?bad}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"%s\" \"${#!x}\"; printf after", "stdout": "before", "stderr": "${#!x}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"%s\" \"${#x#pattern}\"; printf after", "stdout": "before", "stderr": "${#x#pattern}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"%s\" \"${missing:-$'${x\\\\\\n}'}\"; printf after", "stdout": "before", "stderr": "${x\\\n}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"%s\" \"${missing:-$'${\\\\\\nx}'}\"; printf after", "stdout": "before", "stderr": "${\\\nx}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"%s\" \"${missing:-$'${x\\\\\\n:-yes}'}\"; printf after", "stdout": "before", "stderr": "${x\\\n:-yes}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" \"${x:}\"; printf after", "stdout": "before", "stderr": "${x:}: bad substitution\n", "status": 1},
  {"source": "x=abc; printf before; printf \"<%s>\" \"${x:}\"; printf after", "stdout": "before", "stderr": "${x:}: bad substitution\n", "status": 1},
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`invalid expansion ${index}, restore=${restore}`, async () => {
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
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
  } finally { await fs.destroy(); }
});
