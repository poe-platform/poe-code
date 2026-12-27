import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

for (const builtin of ['declare', 'typeset', 'local', 'readonly', 'export']) for (const suffix of ['', ' ignored', ' 2>&-', ' 1>&-']) {
  for (const restore of [false, true]) test(`${builtin} help${suffix}, restore=${restore}`, async () => {
    const source = `${builtin} --help${suffix}`;
    const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
    let execution = new DurableExecution(source, { fs, commands });
    try {
      for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 2);
      assert.equal(execution.result.stderr.length, 0);
      const text = new TextDecoder().decode(execution.result.stdout);
      if (suffix === ' 1>&-') assert.equal(text, '');
      else { assert.ok(text.startsWith(`${builtin}: ${builtin} [`)); assert.ok(text.includes('variable')); }
    } finally { await fs.destroy(); }
  });
}

for (const builtin of ['declare', 'typeset', 'local', 'readonly', 'export']) test(`${builtin} help streams through restored bounded pipes`, async () => {
  const source = `set -o pipefail; f(){ ${builtin} -p --help; }; f | while IFS= read -r line; do printf '%s\n' "$line"; done`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } }), writes = 0;
  try {
    for (let count = 0; count < 4000 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(); if (event.kind === 'after-shell-write') writes++;
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 2);
    assert.equal(execution.result.stderr.length, 0);
    const text = new TextDecoder().decode(execution.result.stdout);
    assert.ok(text.startsWith(`${builtin}: ${builtin} [`));
    assert.equal(text.split(`${builtin}: ${builtin}`).length, 2); assert.ok(writes > 1);
    const uninterrupted = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
    await uninterrupted.run();
    assert.deepEqual(execution.result.stdout, uninterrupted.result.stdout);
  } finally { await fs.destroy(); }
});

// Recorded Bash statuses and diagnostics; help text is maintained by this package.
const cases = [
  { source: 'local -p --help', status: 1, stdout: '', stderr: 'local: can only be used in a function\n' },
  { source: 'local -z --help', status: 1, stdout: '', stderr: 'local: can only be used in a function\n' },
  { source: 'declare -- --help', status: 1, stdout: '', stderr: "declare: `--help': not a valid identifier\n" },
  { source: 'f(){ local -z --help; }; f', status: 2, stdout: '', stderr: 'local: -z: invalid option\nlocal: usage: local [option] name[=value] ...\n' },
  {"source": "x=old; declare -r --help x=new 1>&-; printf \"%s|%s\" \"$?\" \"$x\"; declare -p x", "stdout": "2|olddeclare -- x=\"old\"\n", "stderr": "", "status": 0},
  {"source": "x=old; declare --help -r x=new 1>&-; printf \"%s|%s\" \"$?\" \"$x\"; declare -p x", "stdout": "2|olddeclare -- x=\"old\"\n", "stderr": "", "status": 0},
  {"source": "declare --help x=(one two) 1>&-; printf \"status:%s|\" \"$?\"; declare -p x", "stdout": "status:2|declare -al x=([0]=\"one\" [1]=\"two\")\n", "stderr": "", "status": 0},
  {"source": "local --help x=(one two) 1>&-; printf \"status:%s|\" \"$?\"; declare -p x", "stdout": "status:2|declare -al x=([0]=\"one\" [1]=\"two\")\n", "stderr": "", "status": 0},
  {"source": "f(){ local -p --help 1>&-; }; f; printf \"status:%s\" \"$?\"", "stdout": "status:2", "stderr": "", "status": 0},
  {"source": "! local --help 1>&-; printf \"status:%s\" \"$?\"", "stdout": "status:0", "stderr": "", "status": 0},
  {"source": "set -e; declare --help 1>&-; printf bad", "stdout": "", "stderr": "", "status": 2},
  {"source": "declare x=old --help; printf \"status:%s|\" \"$?\"; declare -p x", "stdout": "status:1|declare -- x=\"old\"\n", "stderr": "declare: `--help': not a valid identifier\n", "status": 0},
  {"source": "local --help --bad 1>&-; printf \"status:%s\" \"$?\"", "stdout": "status:2", "stderr": "", "status": 0},
];
for (const fixture of cases) test(`help respects argument ordering: ${fixture.source}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
  } finally { await fs.destroy(); }
});
