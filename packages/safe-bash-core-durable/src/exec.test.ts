import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, statFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

const fixtures = [
  {
    "source": ": {fd}>file; exec {fd}>&-; emit X >&\"$fd\"; record \"$?\" \"$fd\"",
    "status": 0,
    "stdout": "<1><10>",
    "stderr": "bash: line 1: \"$fd\": Bad file descriptor\n",
    "files": {
      "file": ""
    }
  },
  {
    "source": "exec 3>file; emit X >&3; exec 3>&-; emit Y >&3; record \"$?\"",
    "status": 0,
    "stdout": "<1>",
    "stderr": "bash: line 1: 3: Bad file descriptor\n",
    "files": {
      "file": "X"
    }
  },
  {
    "source": "exec >file; emit X; exec 1>&2; emit Y",
    "status": 0,
    "stdout": "",
    "stderr": "Y",
    "files": {
      "file": "X"
    }
  },
  {
    "source": "trap \"emit exit\" EXIT; exec true; emit wrong",
    "status": 0,
    "stdout": "",
    "stderr": "",
    "files": {
      "file": "abcdef"
    }
  },
  {
    "source": "trap \"emit exit\" EXIT; exec false; emit wrong",
    "status": 1,
    "stdout": "",
    "stderr": "",
    "files": {
      "file": "abcdef"
    }
  },
  {
    "source": "trap \"emit exit\" EXIT; exec definitely_not_a_command_384384; emit wrong",
    "status": 127,
    "stdout": "exit",
    "stderr": "bash: line 1: exec: definitely_not_a_command_384384: not found\n",
    "files": {
      "file": "abcdef"
    }
  },
  {
    "source": "shopt -s execfail; trap \"emit exit\" EXIT; exec definitely_not_a_command_384384; record \"$?\"",
    "status": 0,
    "stdout": "<127>exit",
    "stderr": "bash: line 1: exec: definitely_not_a_command_384384: not found\n",
    "files": {
      "file": "abcdef"
    }
  },
  {
    "source": "exec -z >file; record \"$?\"; emit after",
    "status": 0,
    "stdout": "",
    "stderr": "bash: line 1: exec: -z: invalid option\nexec: usage: exec [-cl] [-a name] [command [argument ...]] [redirection ...]\n",
    "files": {
      "file": "<2>after"
    }
  },
  {
    "source": "x=old; x=new exec; record \"$x\"",
    "status": 0,
    "stdout": "<old>",
    "stderr": "",
    "files": {
      "file": "abcdef"
    }
  },
  {
    "source": "exec -c; record \"$?\"",
    "status": 0,
    "stdout": "<0>",
    "stderr": "",
    "files": {
      "file": "abcdef"
    }
  },
  {
    "source": "exec -a name; record \"$?\"",
    "status": 0,
    "stdout": "<0>",
    "stderr": "",
    "files": {
      "file": "abcdef"
    }
  },
  {
    "source": "exec -a; record \"$?\"; emit after",
    "status": 0,
    "stdout": "<2>after",
    "stderr": "bash: line 1: exec: -a: option requires an argument\nexec: usage: exec [-cl] [-a name] [command [argument ...]] [redirection ...]\n",
    "files": {
      "file": "abcdef"
    }
  },
  {
    "source": "( exec 3>file; emit X >&3; ); emit Y >&3; record \"$?\"",
    "status": 0,
    "stdout": "<1>",
    "stderr": "bash: line 1: 3: Bad file descriptor\n",
    "files": {
      "file": "X"
    }
  },
  {
    "source": "{ exec 3>file; emit X >&3; }; emit Y >&3; record \"$?\"",
    "status": 0,
    "stdout": "<0>",
    "stderr": "",
    "files": {
      "file": "XY"
    }
  },
  {
    "source": "exec 3>file; { exec 3>second; emit X >&3; } 3>third; emit Y >&3; record \"$?\"",
    "status": 0,
    "stdout": "<0>",
    "stderr": "",
    "files": {
      "file": "Y",
      "second": "X",
      "third": ""
    }
  },
  {
    "source": "trap 'emit exit' EXIT; exec true >file; emit wrong",
    "status": 0,
    "stdout": "",
    "stderr": "",
    "files": {
      "file": ""
    }
  },
  {
    "source": "trap 'emit exit' EXIT; ! exec false; emit wrong",
    "status": 1,
    "stdout": "",
    "stderr": "",
    "files": {
      "file": "abcdef"
    }
  },
  {
    "source": "f(){ exec false; emit wrong; }; trap 'emit exit' EXIT; f; emit wrong",
    "status": 1,
    "stdout": "",
    "stderr": "",
    "files": {
      "file": "abcdef"
    }
  },
  {
    "source": "trap 'emit parent' EXIT; (trap 'emit child' EXIT; exec false; emit wrong); emit after",
    "status": 0,
    "stdout": "afterparent",
    "stderr": "",
    "files": {
      "file": "abcdef"
    }
  },
  {
    "source": "trap 'emit parent' EXIT; (shopt -s execfail; exec nonexistent_194393; emit child); emit after",
    "status": 0,
    "stdout": "afterparent",
    "stderr": "bash: line 1: exec: nonexistent_194393: not found\n",
    "files": {
      "file": "abcdef"
    }
  },
  {
    "source": "exec false | emit pipe; emit after",
    "status": 0,
    "stdout": "pipeafter",
    "stderr": "",
    "files": {
      "file": "abcdef"
    }
  },
  {
    "source": "set -o pipefail; exec false | emit pipe; record \"$?\"",
    "status": 0,
    "stdout": "pipe<1>",
    "stderr": "",
    "files": {
      "file": "abcdef"
    }
  },
  {
    "source": "exec 3>file; f(){ exec 3>second; }; f; emit X >&3",
    "status": 0,
    "stdout": "",
    "stderr": "",
    "files": {
      "file": "",
      "second": "X"
    }
  },
  {
    "source": "shopt -s varredir_close; exec {fd}>file; emit X >&\"$fd\"; record \"$?\"",
    "status": 0,
    "stdout": "<0>",
    "stderr": "",
    "files": {
      "file": "X"
    }
  },
  {
    "source": "exec 3>file 4>missing/path; emit X >&3; record \"$?\"",
    "status": 0,
    "stdout": "<1>",
    "stderr": "bash: line 1: missing/path: No such file or directory\nbash: line 1: 3: Bad file descriptor\n",
    "files": {
      "file": ""
    }
  },
  {
    "source": "exec {fd}>file 4>missing/path; emit X >&\"$fd\"; record \"$?\"",
    "status": 0,
    "stdout": "<0>",
    "stderr": "bash: line 1: missing/path: No such file or directory\n",
    "files": {
      "file": "X"
    }
  },
  {
    "source": "exec -c >file; emit X",
    "status": 0,
    "stdout": "",
    "stderr": "",
    "files": {
      "file": "X"
    }
  },
  {
    "source": "exec -a custom >file; emit X",
    "status": 0,
    "stdout": "",
    "stderr": "",
    "files": {
      "file": "X"
    }
  },
  {
    "source": "exec -z >file; emit X; record \"$?\"",
    "status": 0,
    "stdout": "",
    "stderr": "bash: line 1: exec: -z: invalid option\nexec: usage: exec [-cl] [-a name] [command [argument ...]] [redirection ...]\n",
    "files": {
      "file": "X<0>"
    }
  },
  {
    "source": "shopt -s execfail; set -e; trap 'emit exit' EXIT; exec nonexistent_194393; emit wrong",
    "status": 127,
    "stdout": "exit",
    "stderr": "bash: line 1: exec: nonexistent_194393: not found\n",
    "files": {
      "file": "abcdef"
    }
  },
  {
    "source": "shopt -s execfail; ! exec nonexistent_194393; record \"$?\"",
    "status": 0,
    "stdout": "<0>",
    "stderr": "bash: line 1: exec: nonexistent_194393: not found\n",
    "files": {
      "file": "abcdef"
    }
  },
  {
    "source": "exec(){ emit function; }; exec 3>file; emit X >&3; record \"$?\"",
    "status": 0,
    "stdout": "function<1>",
    "stderr": "bash: line 1: 3: Bad file descriptor\n",
    "files": {
      "file": ""
    }
  },
  {
    "source": "exec -- ''; emit wrong",
    "status": 127,
    "stdout": "",
    "stderr": "bash: line 1: exec: : not found\n",
    "files": {
      "file": "abcdef"
    }
  },
  {
    "source": "trap 'emit exit' EXIT; exec /nonexistent_exec_194393; emit wrong",
    "status": 127,
    "stdout": "",
    "stderr": "bash: line 1: /nonexistent_exec_194393: No such file or directory\n",
    "files": {
      "file": "abcdef"
    }
  },
  {
    "source": "trap 'emit exit' EXIT; exec ./nonexistent_exec_194393; emit wrong",
    "status": 127,
    "stdout": "",
    "stderr": "bash: line 1: /home/kjopek/worspace/poe-code/out/tmp60nz4u_j/nonexistent_exec_194393: No such file or directory\n",
    "files": {
      "file": "abcdef"
    }
  },
  {
    "source": "shopt -s execfail; trap 'emit exit' EXIT; exec /nonexistent_exec_194393; emit after",
    "status": 0,
    "stdout": "afterexit",
    "stderr": "bash: line 1: /nonexistent_exec_194393: No such file or directory\n",
    "files": {
      "file": "abcdef"
    }
  },
  {
    "source": "shopt -s execfail; (trap 'emit child' EXIT; exec /nonexistent_exec_194393; emit wrong); emit after",
    "status": 0,
    "stdout": "after",
    "stderr": "bash: line 1: /nonexistent_exec_194393: No such file or directory\n",
    "files": {
      "file": "abcdef"
    }
  },
  {
    "source": "shopt -s execfail; (trap 'emit child' EXIT; exec nonexistent_exec_194393; emit wrong); emit after",
    "status": 0,
    "stdout": "childafter",
    "stderr": "bash: line 1: exec: nonexistent_exec_194393: not found\n",
    "files": {
      "file": "abcdef"
    }
  },
  {
    "source": "shopt -s execfail; record \"$(trap 'emit child' EXIT; exec nonexistent_exec_194393; emit wrong)\"",
    "status": 0,
    "stdout": "<child>",
    "stderr": "bash: line 1: exec: nonexistent_exec_194393: not found\n",
    "files": {
      "file": "abcdef"
    }
  }
];
for (const fixture of fixtures) test('exec restores recorded Bash behavior: ' + fixture.source, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/file', new TextEncoder().encode('abcdef'));
  const commands = new CommandRegistry([
    { name: 'true', execute: () => ({ exitCode: 0 }) },
    { name: 'false', execute: () => ({ exitCode: 1 }) },
    { name: 'record', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.map(arg => '<' + arg + '>').join(''))); return { exitCode: 0 }; } },
    { name: 'emit', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join(''))); return { exitCode: 0 }; } },
  ]);
  let execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    if (fixture.stderr.includes('bash:')) assert.ok(execution.result.stderr.length);
    else assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    for (const path of ['file', 'second', 'third']) {
      if (Object.hasOwn(fixture.files, path)) assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/' + path)), (fixture.files as Record<string, string>)[path]);
      else await assert.rejects(statFusePath(fs, '/' + path), { code: 'ENOENT' });
    }
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});
