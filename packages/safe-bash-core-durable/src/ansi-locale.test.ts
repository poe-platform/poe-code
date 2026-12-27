import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 output. ANSI-C quotes use the locale at parsing time.
const cases = [
  {"source": "printf '%s' $'\\u0080'", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "LC_ALL=C.UTF-8; printf '%s' $'\\u0080'", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "LC_ALL=C.UTF-8\nprintf '%s' $'\\u0080'", "locale": "C", "stdout": [194, 128], "stderr": "", "status": 0},
  {"source": "LC_ALL=C; printf '%s' $'\\u0080'", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "LC_ALL=C\nprintf '%s' $'\\u0080'", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "f(){ printf '%s' $'\\u0080'; }; LC_ALL=C.UTF-8; f", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "printf '%s' $'\\u0080'", "locale": "C.UTF-8", "stdout": [194, 128], "stderr": "", "status": 0},
  {"source": "LC_ALL=C.UTF-8; printf '%s' $'\\u0080'", "locale": "C.UTF-8", "stdout": [194, 128], "stderr": "", "status": 0},
  {"source": "LC_ALL=C.UTF-8\nprintf '%s' $'\\u0080'", "locale": "C.UTF-8", "stdout": [194, 128], "stderr": "", "status": 0},
  {"source": "LC_ALL=C; printf '%s' $'\\u0080'", "locale": "C.UTF-8", "stdout": [194, 128], "stderr": "", "status": 0},
  {"source": "LC_ALL=C\nprintf '%s' $'\\u0080'", "locale": "C.UTF-8", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "f(){ printf '%s' $'\\u0080'; }; LC_ALL=C.UTF-8; f", "locale": "C.UTF-8", "stdout": [194, 128], "stderr": "", "status": 0},
  {"source": "LC_ALL=C; eval \"printf '%s' \\$'\\u0080'\"", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "f(){ local LC_ALL=C; printf '%s' $'\\u0080'; }; f", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "{ read x; printf '%s' \"$x\"; } <<$'\\u0080'\nbody\n\\u0080\n", "locale": "C", "stdout": [98, 111, 100, 121], "stderr": "", "status": 0},
  {"source": "printf '%s' $'\\uD800'", "locale": "C", "stdout": [92, 117, 68, 56, 48, 48], "stderr": "", "status": 0},
  {"source": "printf '%s' $'\\U00110000'", "locale": "C", "stdout": [92, 85, 48, 48, 49, 49, 48, 48, 48, 48], "stderr": "", "status": 0},
  {"source": "printf '%s' $'\\U7fffffff'", "locale": "C", "stdout": [92, 85, 55, 70, 70, 70, 70, 70, 70, 70], "stderr": "", "status": 0},
  {"source": "LC_ALL=C; eval \"printf '%s' \\$'\\u0080'\"", "locale": "C.UTF-8", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "f(){ local LC_ALL=C; printf '%s' $'\\u0080'; }; f", "locale": "C.UTF-8", "stdout": [194, 128], "stderr": "", "status": 0},
  {"source": "{ read x; printf '%s' \"$x\"; } <<$'\\u0080'\nbody\n\u0080\n", "locale": "C.UTF-8", "stdout": [98, 111, 100, 121], "stderr": "", "status": 0},
  {"source": "printf '%s' $'\\uD800'", "locale": "C.UTF-8", "stdout": [237, 160, 128], "stderr": "", "status": 0},
  {"source": "printf '%s' $'\\U00110000'", "locale": "C.UTF-8", "stdout": [244, 144, 128, 128], "stderr": "", "status": 0},
  {"source": "printf '%s' $'\\U7fffffff'", "locale": "C.UTF-8", "stdout": [253, 191, 191, 191, 191, 191], "stderr": "", "status": 0},
  {"source": "printf '%s' $'\\UFFFFFFFF'", "locale": "C", "stdout": [], "stderr": "", "status": 0},
  {"source": "printf '%s' $'\\U80000000'", "locale": "C", "stdout": [], "stderr": "", "status": 0},
  {"source": "printf '%s' $'\\U000000e9' $'\\u00E9' $'\\u80'", "locale": "C", "stdout": [92, 117, 48, 48, 69, 57, 92, 117, 48, 48, 69, 57, 92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "LC_ALL=C; printf '%s' \"$(printf '%s' $'\\u0080')\"", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "printf '%s' \"$(LC_ALL=C\nprintf '%s' $'\\u0080')\"", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "(LC_ALL=C\nprintf '%s' $'\\u0080')", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "{ LC_ALL=C\nprintf '%s' $'\\u0080'; }", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "printf '%s' `LC_ALL=C\nprintf '%s' $'\\u0080'`", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "LC_ALL=C; printf '%s' `printf '%s' $'\\u0080'`", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "LC_ALL=C.UTF-8; printf '%s' `printf '%s' $'\\u0080'`", "locale": "C", "stdout": [194, 128], "stderr": "", "status": 0},
  {"source": "eval \"printf '%s' \\$'\\u0080'\"; LC_ALL=C; eval \"printf '%s' \\$'\\u0080'\"", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48, 92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "LC_ALL=C\neval \"printf '%s' \\$'\\u0080'\"\nLC_ALL=C.UTF-8\neval \"printf '%s' \\$'\\u0080'\"", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48, 194, 128], "stderr": "", "status": 0},
  {"source": "printf '%s' $'\\UFFFFFFFF'", "locale": "C.UTF-8", "stdout": [], "stderr": "", "status": 0},
  {"source": "printf '%s' $'\\U80000000'", "locale": "C.UTF-8", "stdout": [], "stderr": "", "status": 0},
  {"source": "printf '%s' $'\\U000000e9' $'\\u00E9' $'\\u80'", "locale": "C.UTF-8", "stdout": [195, 169, 195, 169, 194, 128], "stderr": "", "status": 0},
  {"source": "LC_ALL=C; printf '%s' \"$(printf '%s' $'\\u0080')\"", "locale": "C.UTF-8", "stdout": [194, 128], "stderr": "", "status": 0},
  {"source": "printf '%s' \"$(LC_ALL=C\nprintf '%s' $'\\u0080')\"", "locale": "C.UTF-8", "stdout": [194, 128], "stderr": "", "status": 0},
  {"source": "(LC_ALL=C\nprintf '%s' $'\\u0080')", "locale": "C.UTF-8", "stdout": [194, 128], "stderr": "", "status": 0},
  {"source": "{ LC_ALL=C\nprintf '%s' $'\\u0080'; }", "locale": "C.UTF-8", "stdout": [194, 128], "stderr": "", "status": 0},
  {"source": "printf '%s' `LC_ALL=C\nprintf '%s' $'\\u0080'`", "locale": "C.UTF-8", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "LC_ALL=C; printf '%s' `printf '%s' $'\\u0080'`", "locale": "C.UTF-8", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "LC_ALL=C.UTF-8; printf '%s' `printf '%s' $'\\u0080'`", "locale": "C.UTF-8", "stdout": [194, 128], "stderr": "", "status": 0},
  {"source": "eval \"printf '%s' \\$'\\u0080'\"; LC_ALL=C; eval \"printf '%s' \\$'\\u0080'\"", "locale": "C.UTF-8", "stdout": [194, 128, 92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "LC_ALL=C\neval \"printf '%s' \\$'\\u0080'\"\nLC_ALL=C.UTF-8\neval \"printf '%s' \\$'\\u0080'\"", "locale": "C.UTF-8", "stdout": [92, 117, 48, 48, 56, 48, 194, 128], "stderr": "", "status": 0},
  {"source": "LC_ALL=C;\nprintf '%s' $'\\u0080'", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "LC_ALL=C; # comment\nprintf '%s' $'\\u0080'", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "LC_ALL=C;\n\nprintf '%s' $'\\u0080'", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "LC_ALL=C;\\\nprintf '%s' $'\\u0080'", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "LC_ALL=C &&\nprintf '%s' $'\\u0080'", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "code=$'LC_ALL=C\\nprintf \\'%s\\' $\\'\\\\u0080\\''; eval \"$code\"; eval \"$code\"", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48, 92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "f(){ printf '%s' `LC_ALL=C\nprintf '%s' $'\\u0080'`; }; f; f", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48, 92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "f(){ printf '%s' `printf '%s' $'\\u0080'`; }; f; LC_ALL=C; f", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48, 92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "printf '%s' `LC_ALL=C;\nprintf '%s' $'\\u0080'`", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "printf '%s' `LC_ALL=C; printf '%s' $'\\u0080'`", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "printf '%s' `printf '%s' \\`LC_ALL=C; printf '%s' $'\\u0080'\\``", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "printf '%s' `printf '%s' \\`LC_ALL=C\nprintf '%s' $'\\u0080'\\``", "locale": "C", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "LC_ALL=C;\nprintf '%s' $'\\u0080'", "locale": "C.UTF-8", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "LC_ALL=C; # comment\nprintf '%s' $'\\u0080'", "locale": "C.UTF-8", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "LC_ALL=C;\n\nprintf '%s' $'\\u0080'", "locale": "C.UTF-8", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "LC_ALL=C;\\\nprintf '%s' $'\\u0080'", "locale": "C.UTF-8", "stdout": [194, 128], "stderr": "", "status": 0},
  {"source": "LC_ALL=C &&\nprintf '%s' $'\\u0080'", "locale": "C.UTF-8", "stdout": [194, 128], "stderr": "", "status": 0},
  {"source": "code=$'LC_ALL=C\\nprintf \\'%s\\' $\\'\\\\u0080\\''; eval \"$code\"; eval \"$code\"", "locale": "C.UTF-8", "stdout": [92, 117, 48, 48, 56, 48, 92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "f(){ printf '%s' `LC_ALL=C\nprintf '%s' $'\\u0080'`; }; f; f", "locale": "C.UTF-8", "stdout": [92, 117, 48, 48, 56, 48, 92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "f(){ printf '%s' `printf '%s' $'\\u0080'`; }; f; LC_ALL=C; f", "locale": "C.UTF-8", "stdout": [194, 128, 92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "printf '%s' `LC_ALL=C;\nprintf '%s' $'\\u0080'`", "locale": "C.UTF-8", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0},
  {"source": "printf '%s' `LC_ALL=C; printf '%s' $'\\u0080'`", "locale": "C.UTF-8", "stdout": [194, 128], "stderr": "", "status": 0},
  {"source": "printf '%s' `printf '%s' \\`LC_ALL=C; printf '%s' $'\\u0080'\\``", "locale": "C.UTF-8", "stdout": [194, 128], "stderr": "", "status": 0},
  {"source": "printf '%s' `printf '%s' \\`LC_ALL=C\nprintf '%s' $'\\u0080'\\``", "locale": "C.UTF-8", "stdout": [92, 117, 48, 48, 56, 48], "stderr": "", "status": 0}
];
for (const entry of cases) test('ANSI-C quoting preserves its parsing locale across restore: ' + entry.locale + ' / ' + entry.source, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(entry.source, { fs, commands, env: { LC_ALL: entry.locale } });
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(entry.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, entry.status);
    assert.deepEqual([...execution.result.stdout], entry.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), entry.stderr);
  } finally { await fs.destroy(); }
});
