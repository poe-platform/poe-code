import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, createDeviceFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 results; native reference commands are not run in tests.
const cases = [
  {
    "source": "false | true; : 2>/dev/null >/nonexistent-parent-dir/out; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "1:1:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! : 2>/dev/null >/nonexistent-parent-dir/out; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:1:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; { :; } 2>/dev/null >/nonexistent-parent-dir/out; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "1:1:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! { :; } 2>/dev/null >/nonexistent-parent-dir/out; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "1:1:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ( : ) 2>/dev/null >/nonexistent-parent-dir/out; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "1:1:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! ( : ) 2>/dev/null >/nonexistent-parent-dir/out; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "1:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; if :; then :; fi 2>/dev/null >/nonexistent-parent-dir/out; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "1:1:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! if :; then :; fi 2>/dev/null >/nonexistent-parent-dir/out; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "1:1:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; for x in one; do :; done 2>/dev/null >/nonexistent-parent-dir/out; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "1:1:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! for x in one; do :; done 2>/dev/null >/nonexistent-parent-dir/out; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "1:1:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; [[ x == x ]] 2>/dev/null >/nonexistent-parent-dir/out; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "1:1:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! [[ x == x ]] 2>/dev/null >/nonexistent-parent-dir/out; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "1:1:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ((1)) 2>/dev/null >/nonexistent-parent-dir/out; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "1:1:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! ((1)) 2>/dev/null >/nonexistent-parent-dir/out; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "1:1:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; while :; do break; done 2>/dev/null >/nonexistent-parent-dir/out; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "1:1:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! while :; do break; done 2>/dev/null >/nonexistent-parent-dir/out; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "1:1:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; case x in x) :;; esac 2>/dev/null >/nonexistent-parent-dir/out; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "1:1:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! case x in x) :;; esac 2>/dev/null >/nonexistent-parent-dir/out; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "1:1:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; f(){ :; } 2>/dev/null >/nonexistent-parent-dir/out; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:1:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! f(){ :; } 2>/dev/null >/nonexistent-parent-dir/out; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "1:1:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; [[ -n ${x:=side} ]] 2>/dev/null >/nonexistent-parent-dir/out; printf \"%s:%s:%s:\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"",
    "output": "1:1 0:unset:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; [[ -n ${x:=side} ]] 2>/dev/null >/sink; printf \"%s:%s:%s:\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"",
    "output": "0:0:side:",
    "status": 0,
    "stderr": ""
  }
];
for (const entry of cases) test('compound redirection status survives every checkpoint: ' + entry.source, async () => {
  const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem()), commands = new CommandRegistry([
    createPrintfCommand(), { name: 'true', execute: () => ({ exitCode: 0 }) }, { name: 'false', execute: () => ({ exitCode: 1 }) },
  ]);
  let execution = new DurableExecution(entry.source, { fs, commands });
  try {
    for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(entry.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, entry.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), entry.output);
    const diagnostic = new TextDecoder().decode(execution.result.stderr);
    const expected = entry.stderr.split('\n').filter(Boolean).map(line => line.slice(line.indexOf(': ', line.indexOf(': ') + 2) + 2));
    if (expected.length) for (const message of expected) assert.ok(diagnostic.includes(message), diagnostic);
    else assert.equal(diagnostic, '');
  } finally { await fs.destroy(); }
});
