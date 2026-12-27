import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, createDeviceFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 results; native reference commands are not run in tests.
const cases = [
  {
    "source": "declare -n r; read r <<< x; x=one; printf \"%s\" \"$r\"; declare -p r x",
    "output": "onedeclare -n r=\"x\"\ndeclare -- x=\"one\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r; read r <<< \"bad name\"; printf \"%s:\" \"$?\"; declare -p r",
    "output": "1:declare -n r\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: read: `bad name': not a valid identifier\n"
  },
  {
    "source": "declare -n r; read -a r <<< \"one two\"; printf \"%s:\" \"$?\"; declare -p r",
    "output": "0:declare -a r=([0]=\"one\" [1]=\"two\")\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: warning: r: removing nameref attribute\n"
  },
  {
    "source": "declare -n r; mapfile -t r <<< one; printf \"%s:\" \"$?\"; declare -p r",
    "output": "0:declare -a r=([0]=\"one\")\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: warning: r: removing nameref attribute\n"
  },
  {
    "source": "declare -n r; set -- -a; getopts a r; printf \"%s:\" \"$?\"; declare -p r a",
    "output": "0:declare -n r=\"a\"\n",
    "status": 1,
    "stderr": "/usr/bin/bash: line 1: declare: a: not found\n"
  },
  {
    "source": "declare -n r; printf \"%s\" \"${r:=bad name}\"; declare -p r",
    "output": "",
    "status": 1,
    "stderr": "/usr/bin/bash: line 1: `bad name': not a valid identifier\n"
  },
  {
    "source": "declare -n r; for r in \"bad name\"; do printf inside; done; printf after; declare -p r",
    "output": "afterdeclare -n r\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: `bad name': not a valid identifier\n"
  },
  {
    "source": "declare -n r=x; for r in \"bad name\"; do printf inside; done; printf after; declare -p r x",
    "output": "afterdeclare -n r=\"x\"\n",
    "status": 1,
    "stderr": "/usr/bin/bash: line 1: `bad name': not a valid identifier\n/usr/bin/bash: line 1: declare: x: not found\n"
  },
  {
    "source": "declare -n r; export r; declare -p r",
    "output": "declare -n r\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: export: `': not a valid identifier\n"
  },
  {
    "source": "declare -n r; readonly r; declare -p r",
    "output": "declare -n r\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: readonly: `': not a valid identifier\n"
  },
  {
    "source": "declare -n r; declare r=\"bad name\"; printf \"%s:\" \"$?\"; declare -p r",
    "output": "1:",
    "status": 1,
    "stderr": "/usr/bin/bash: line 1: declare: `bad name': not a valid identifier\n/usr/bin/bash: line 1: declare: r: not found\n"
  },
  {
    "source": "declare -n r; r+=x; x=one; printf \"%s\" \"$r\"",
    "output": "one",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; declare +n r=\"bad name\"; declare -p r x",
    "output": "declare -- r=\"x\"\ndeclare -- x=\"bad name\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; f(){ local -n r; read r <<< y; y=two; printf \"%s:\" \"$r\"; }; f; printf \"%s\" \"$r\"",
    "output": "two:one",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; unset r x; declare -p r",
    "output": "declare -n r=\"x\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r=s s=r; read r <<< one; declare -p r s",
    "output": "declare -n r=\"s\"\ndeclare -n s=\"r\"\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: warning: r: circular name reference\n"
  },
  {
    "source": "declare -n r=s s=r; r=one; declare -p r s",
    "output": "",
    "status": 1,
    "stderr": "/usr/bin/bash: line 1: warning: r: circular name reference\n"
  },
  {
    "source": "declare -n r=s s=r; unset r; declare -p r s",
    "output": "declare -n s=\"r\"\n",
    "status": 1,
    "stderr": "/usr/bin/bash: line 1: warning: r: circular name reference\n/usr/bin/bash: line 1: warning: r: circular name reference\n/usr/bin/bash: line 1: declare: r: not found\n"
  },
  {
    "source": "x=1; f(){ local -nr x=x; x=two; }; f; declare -p x",
    "output": "declare -- x=\"two\"\n",
    "status": 0,
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n"
  },
  {
    "source": "readonly x=1; f(){ local -n r=x; ((r++)); }; f; declare -p x",
    "output": "declare -r x=\"1\"\n",
    "status": 0,
    "stderr": "environment: line 1: x: readonly variable\n"
  },
  {
    "source": "declare -n r; r=(one two); printf after; declare -p r",
    "output": "afterdeclare -a r=([0]=\"one\" [1]=\"two\")\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: warning: r: removing nameref attribute\n"
  },
  {
    "source": "declare -n r=x; unset -n -f -v r; declare -p r",
    "output": "declare -n r=\"x\"\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: unset: cannot simultaneously unset a function and a variable\n"
  },
  {
    "source": "declare -n r=x; unset -v -n -f r; declare -p r",
    "output": "declare -n r=\"x\"\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: unset: cannot simultaneously unset a function and a variable\n"
  },
  {
    "source": "declare -n r=x; export -n r; declare -p r x",
    "output": "declare -n r=\"x\"\n",
    "status": 1,
    "stderr": "/usr/bin/bash: line 1: declare: x: not found\n"
  },
  {
    "source": "declare -n r=s s=r; export r; printf \"%s:\" \"$?\"; declare -p r s",
    "output": "0:declare -n r=\"s\"\ndeclare -n s=\"r\"\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: warning: r: circular name reference\n/usr/bin/bash: line 1: warning: r: circular name reference\n"
  },
  {
    "source": "declare -n r=s s=r; readonly r; printf \"%s:\" \"$?\"; declare -p r s",
    "output": "0:declare -n r=\"s\"\ndeclare -n s=\"r\"\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: warning: r: circular name reference\n/usr/bin/bash: line 1: warning: r: circular name reference\n"
  },
  {
    "source": "declare -n r=s s=r; declare r=one; printf \"%s:\" \"$?\"; declare -p r s",
    "output": "0:declare -n r=\"s\"\ndeclare -n s=\"r\"\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: warning: r: circular name reference\n/usr/bin/bash: line 1: warning: r: circular name reference\n"
  },
  {
    "source": "declare -n r=s s=r; read -a r <<< one; printf \"%s:\" \"$?\"; declare -p r s",
    "output": "0:declare -a r=([0]=\"one\")\ndeclare -n s=\"r\"\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: warning: r: circular name reference\n"
  },
  {
    "source": "declare -n r=s s=r; mapfile -t r <<< one; printf \"%s:\" \"$?\"; declare -p r s",
    "output": "0:declare -a r=([0]=\"one\")\ndeclare -n s=\"r\"\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: warning: r: circular name reference\n"
  },
  {
    "source": "declare -n r=s s=r; getopts a r -a; printf \"%s:\" \"$?\"; declare -p r s",
    "output": "1:declare -n r=\"s\"\ndeclare -n s=\"r\"\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: warning: r: circular name reference\n"
  },
  {
    "source": "declare -n r=s s=r; r=(one two); printf after; declare -p r s",
    "output": "afterdeclare -a r=([0]=\"one\" [1]=\"two\")\ndeclare -n s=\"r\"\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: warning: r: circular name reference\n"
  },
  {
    "source": "declare -n r=s s=r; printf \"%s\" \"${r:=one}\"; declare -p r s",
    "output": "",
    "status": 1,
    "stderr": "/usr/bin/bash: line 1: warning: r: circular name reference\n/usr/bin/bash: line 1: warning: r: circular name reference\n"
  },
  {
    "source": "declare -n r=s; declare -n s; r=x; x=one; declare -p r s x",
    "output": "",
    "status": 1,
    "stderr": ""
  },
  {
    "source": "declare -n r=s; declare -n s; read -a r <<< one; declare -p r s",
    "output": "declare -n r=\"s\"\ndeclare -a s=([0]=\"one\")\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: warning: r: removing nameref attribute\n"
  },
  {
    "source": "declare -n r=s; declare -n s; mapfile -t r <<< one; declare -p r s",
    "output": "declare -n r=\"s\"\ndeclare -a s=([0]=\"one\")\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: warning: r: removing nameref attribute\n"
  },
  {
    "source": "declare -n r; export r=\"bad name\"; printf \"%s:\" \"$?\"; declare -p r",
    "output": "1:declare -n r\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: export: `bad name': not a valid identifier\n/usr/bin/bash: line 1: export: `': not a valid identifier\n"
  },
  {
    "source": "declare -n r; readonly r=\"bad name\"; printf \"%s:\" \"$?\"; declare -p r",
    "output": "1:declare -n r\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: readonly: `bad name': not a valid identifier\n/usr/bin/bash: line 1: readonly: `': not a valid identifier\n"
  },
  {
    "source": "x=1; f(){ local -nr x=x; read x <<< two; }; f; declare -p x",
    "output": "declare -- x=\"two\"\n",
    "status": 0,
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n"
  },
  {
    "source": "x=1; f(){ local -nr x=x; ((x++)); }; f; declare -p x",
    "output": "declare -- x=\"2\"\n",
    "status": 0,
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n"
  },
  {
    "source": "declare -n r; export -n r; printf \"%s:\" \"$?\"; declare -p r",
    "output": "0:declare -n r\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r=s; declare -n s; printf \"%s:\" \"${r:=x}\"; x=one; declare -p r s x",
    "output": "",
    "status": 1,
    "stderr": ""
  }
];
for (const entry of cases) test('nameref bindings survive every checkpoint: ' + entry.source, async () => {
  const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem()), commands = new CommandRegistry([createPrintfCommand()]);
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

test('declaring a local self reference reports both declaration and resolution warnings', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  try {
    const execution = new DurableExecution('f(){ local -n x=x; }; f', { fs, commands });
    await execution.run();
    assert.equal(new TextDecoder().decode(execution.result.stderr),
      'local: warning: x: circular name reference\nwarning: x: circular name reference\n');
  } finally { await fs.destroy(); }
});
