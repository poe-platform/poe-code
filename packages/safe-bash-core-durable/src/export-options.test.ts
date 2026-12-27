import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded Bash results; reference commands are not run by the test suite.
const cases = [
  {"source": "export -z x=value; printf \"status:%s|\" \"$?\"; declare -p x", "stdout": "status:2|", "stderr": "export: -z: invalid option\nexport: usage: export [-fn] [name[=value] ...] or export -p\ndeclare: x: not found\n", "status": 1},
  {"source": "export -nz x=value; printf \"status:%s|\" \"$?\"; declare -p x", "stdout": "status:2|", "stderr": "export: -z: invalid option\nexport: usage: export [-fn] [name[=value] ...] or export -p\ndeclare: x: not found\n", "status": 1},
  {"source": "export -fz x=value; printf \"status:%s|\" \"$?\"; declare -p x", "stdout": "status:2|", "stderr": "export: -z: invalid option\nexport: usage: export [-fn] [name[=value] ...] or export -p\ndeclare: x: not found\n", "status": 1},
  {"source": "export --bad x=value; printf \"status:%s|\" \"$?\"; declare -p x", "stdout": "status:2|", "stderr": "export: --: invalid option\nexport: usage: export [-fn] [name[=value] ...] or export -p\ndeclare: x: not found\n", "status": 1},
  {"source": "export -$'\\xff' x=value; printf \"status:%s|\" \"$?\"; declare -p x", "stdout": "status:2|", "stderr": [101, 120, 112, 111, 114, 116, 58, 32, 45, 255, 58, 32, 105, 110, 118, 97, 108, 105, 100, 32, 111, 112, 116, 105, 111, 110, 10, 101, 120, 112, 111, 114, 116, 58, 32, 117, 115, 97, 103, 101, 58, 32, 101, 120, 112, 111, 114, 116, 32, 91, 45, 102, 110, 93, 32, 91, 110, 97, 109, 101, 91, 61, 118, 97, 108, 117, 101, 93, 32, 46, 46, 46, 93, 32, 111, 114, 32, 101, 120, 112, 111, 114, 116, 32, 45, 112, 10, 100, 101, 99, 108, 97, 114, 101, 58, 32, 120, 58, 32, 110, 111, 116, 32, 102, 111, 117, 110, 100, 10], "status": 1},
  {"source": "export -\u00e9 x=value; printf \"status:%s|\" \"$?\"; declare -p x", "stdout": "status:2|", "stderr": [101, 120, 112, 111, 114, 116, 58, 32, 45, 195, 58, 32, 105, 110, 118, 97, 108, 105, 100, 32, 111, 112, 116, 105, 111, 110, 10, 101, 120, 112, 111, 114, 116, 58, 32, 117, 115, 97, 103, 101, 58, 32, 101, 120, 112, 111, 114, 116, 32, 91, 45, 102, 110, 93, 32, 91, 110, 97, 109, 101, 91, 61, 118, 97, 108, 117, 101, 93, 32, 46, 46, 46, 93, 32, 111, 114, 32, 101, 120, 112, 111, 114, 116, 32, 45, 112, 10, 100, 101, 99, 108, 97, 114, 101, 58, 32, 120, 58, 32, 110, 111, 116, 32, 102, 111, 117, 110, 100, 10], "status": 1},
  {"source": "export --help 1>&-; printf \"status:%s\" \"$?\"", "stdout": "status:2", "stderr": "", "status": 0},
  {"source": "export -n --help 1>&-; printf \"status:%s\" \"$?\"", "stdout": "status:2", "stderr": "", "status": 0},
  {"source": "export -- --help; printf \"status:%s\" \"$?\"", "stdout": "status:1", "stderr": "export: `--help': not a valid identifier\n", "status": 0},
  {"source": "export -z --help; printf \"status:%s\" \"$?\"", "stdout": "status:2", "stderr": "export: -z: invalid option\nexport: usage: export [-fn] [name[=value] ...] or export -p\n", "status": 0},
  {"source": "x=old; export -nz x=new; printf \"status:%s|\" \"$?\"; declare -p x", "stdout": "status:2|declare -- x=\"old\"\n", "stderr": "export: -z: invalid option\nexport: usage: export [-fn] [name[=value] ...] or export -p\n", "status": 0},
  {"source": "x=old; x=temporary export -xz x=new; printf \"status:%s|\" \"$?\"; declare -p x", "stdout": "status:2|declare -- x=\"old\"\n", "stderr": "export: -x: invalid option\nexport: usage: export [-fn] [name[=value] ...] or export -p\n", "status": 0},
  {"source": "export -z 2>&-; printf \"status:%s\" \"$?\"", "stdout": "status:2", "stderr": "", "status": 0},
  {"source": "set -o pipefail; export -nz 2>&1 | while IFS= read -r line; do printf \"%s\\n\" \"$line\"; done; printf \"status:%s\" \"$?\"", "stdout": "export: -z: invalid option\nexport: usage: export [-fn] [name[=value] ...] or export -p\nstatus:2", "stderr": "", "status": 0},
  {"source": "! export -nz; printf \"status:%s\" \"$?\"", "stdout": "status:0", "stderr": "export: -z: invalid option\nexport: usage: export [-fn] [name[=value] ...] or export -p\n", "status": 0},
  {"source": "set -e; export -nz; printf bad", "stdout": "", "stderr": "export: -z: invalid option\nexport: usage: export [-fn] [name[=value] ...] or export -p\n", "status": 2},
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`export options ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, env: { LC_ALL: 'C' }, limits: { maxPipelineBytes: 2 } });
    for (let count = 0; count < 2000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(typeof fixture.stdout === 'string' ? new TextDecoder().decode(execution.result.stdout) : Array.from(execution.result.stdout), fixture.stdout, fixture.source);
    assert.deepEqual(typeof fixture.stderr === 'string' ? new TextDecoder().decode(execution.result.stderr) : Array.from(execution.result.stderr), fixture.stderr, fixture.source);
    assert.equal(execution.result.exitCode, fixture.status, fixture.source);
  } finally { await fs.destroy(); }
});
