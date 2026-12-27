import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded Bash results; reference commands are not run by the test suite.
const cases = [
  {
    "source": "declare -ai fd;  : {fd[-1]}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -a fd\n",
    "stderr": "fd[-1]: bad array subscript\nfd[-1]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -ai fd; declare -n ref='fd[-1]'; : {ref}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -ai fd\n",
    "stderr": "fd[-1]: bad array subscript\nref: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -ai fd=();  : {fd[-1]}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -a fd=()\n",
    "stderr": "fd[-1]: bad array subscript\nfd[-1]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -ai fd=(); declare -n ref='fd[-1]'; : {ref}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -ai fd=()\n",
    "stderr": "fd[-1]: bad array subscript\nref: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -ai fd=(old);  : {fd[-1]}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:0|declare -ai fd=([0]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ai fd=(old); declare -n ref='fd[-1]'; : {ref}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:0|declare -ai fd=([0]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -aix fd;  : {fd[-1]}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -ax fd\n",
    "stderr": "fd[-1]: bad array subscript\nfd[-1]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -aix fd; declare -n ref='fd[-1]'; : {ref}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -aix fd\n",
    "stderr": "fd[-1]: bad array subscript\nref: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -aix fd=();  : {fd[-1]}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -ax fd=()\n",
    "stderr": "fd[-1]: bad array subscript\nfd[-1]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -aix fd=(); declare -n ref='fd[-1]'; : {ref}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -aix fd=()\n",
    "stderr": "fd[-1]: bad array subscript\nref: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -aix fd=(old);  : {fd[-1]}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:0|declare -aix fd=([0]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -aix fd=(old); declare -n ref='fd[-1]'; : {ref}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:0|declare -aix fd=([0]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -air fd;  : {fd[-1]}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -ar fd\n",
    "stderr": "fd[-1]: bad array subscript\nfd[-1]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -air fd; declare -n ref='fd[-1]'; : {ref}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -air fd\n",
    "stderr": "fd[-1]: bad array subscript\nref: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -air fd=();  : {fd[-1]}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -ar fd=()\n",
    "stderr": "fd[-1]: bad array subscript\nfd[-1]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -air fd=(); declare -n ref='fd[-1]'; : {ref}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -air fd=()\n",
    "stderr": "fd[-1]: bad array subscript\nref: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -air fd=(old);  : {fd[-1]}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -air fd=([0]=\"0\")\n",
    "stderr": "fd: readonly variable\nfd[-1]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -air fd=(old); declare -n ref='fd[-1]'; : {ref}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -air fd=([0]=\"0\")\n",
    "stderr": "fd: readonly variable\nref: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -Ai fd;  : {fd[\"\"]}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -A fd\n",
    "stderr": "fd[\"\"]: bad array subscript\nfd[\"\"]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -Ai fd; declare -n ref='fd[\"\"]'; : {ref}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -Ai fd\n",
    "stderr": "fd[\"\"]: bad array subscript\nref: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -Ai fd=();  : {fd[\"\"]}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -A fd=()\n",
    "stderr": "fd[\"\"]: bad array subscript\nfd[\"\"]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -Ai fd=(); declare -n ref='fd[\"\"]'; : {ref}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -Ai fd=()\n",
    "stderr": "fd[\"\"]: bad array subscript\nref: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -Ai fd=(old);  : {fd[\"\"]}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -A fd=([old]=\"0\" )\n",
    "stderr": "fd[\"\"]: bad array subscript\nfd[\"\"]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -Ai fd=(old); declare -n ref='fd[\"\"]'; : {ref}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -Ai fd=([old]=\"0\" )\n",
    "stderr": "fd[\"\"]: bad array subscript\nref: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -Aix fd;  : {fd[\"\"]}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -Ax fd\n",
    "stderr": "fd[\"\"]: bad array subscript\nfd[\"\"]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -Aix fd; declare -n ref='fd[\"\"]'; : {ref}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -Aix fd\n",
    "stderr": "fd[\"\"]: bad array subscript\nref: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -Aix fd=();  : {fd[\"\"]}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -Ax fd=()\n",
    "stderr": "fd[\"\"]: bad array subscript\nfd[\"\"]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -Aix fd=(); declare -n ref='fd[\"\"]'; : {ref}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -Aix fd=()\n",
    "stderr": "fd[\"\"]: bad array subscript\nref: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -Aix fd=(old);  : {fd[\"\"]}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -Ax fd=([old]=\"0\" )\n",
    "stderr": "fd[\"\"]: bad array subscript\nfd[\"\"]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -Aix fd=(old); declare -n ref='fd[\"\"]'; : {ref}<<< value; printf 'status:%s|' \"$?\"; declare -p fd",
    "stdout": "status:1|declare -Aix fd=([old]=\"0\" )\n",
    "stderr": "fd[\"\"]: bad array subscript\nref: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -i fd=5;  : {fd[$(declare -p fd >&2; printf 0)]}<<< text; declare -p fd",
    "stdout": "declare -ai fd=([0]=\"10\")\n",
    "stderr": "declare -- fd=\"5\"\n",
    "status": 0
  },
  {
    "source": "declare -i fd=5; declare -n ref='fd[$(declare -p fd >&2; printf 0)]'; : {ref}<<< text; declare -p fd",
    "stdout": "declare -ai fd=([0]=\"10\")\n",
    "stderr": "declare -i fd=\"5\"\n",
    "status": 0
  },
  {
    "source": "declare -i fd;  : {fd[$(declare -p fd >&2; printf 0)]}<<< text; declare -p fd",
    "stdout": "declare -ai fd=([0]=\"10\")\n",
    "stderr": "declare -- fd\n",
    "status": 0
  },
  {
    "source": "declare -i fd; declare -n ref='fd[$(declare -p fd >&2; printf 0)]'; : {ref}<<< text; declare -p fd",
    "stdout": "declare -ai fd=([0]=\"10\")\n",
    "stderr": "declare -i fd\n",
    "status": 0
  },
  {
    "source": "declare -ai fd=(5);  : {fd[$(declare -p fd >&2; printf 0)]}<<< text; declare -p fd",
    "stdout": "declare -ai fd=([0]=\"10\")\n",
    "stderr": "declare -a fd=([0]=\"5\")\n",
    "status": 0
  },
  {
    "source": "declare -ai fd=(5); declare -n ref='fd[$(declare -p fd >&2; printf 0)]'; : {ref}<<< text; declare -p fd",
    "stdout": "declare -ai fd=([0]=\"10\")\n",
    "stderr": "declare -ai fd=([0]=\"5\")\n",
    "status": 0
  },
  {
    "source": "declare -Ai fd=([key]=5);  : {fd[$(declare -p fd >&2; printf key)]}<<< text; declare -p fd",
    "stdout": "declare -Ai fd=([key]=\"10\" )\n",
    "stderr": "declare -A fd=([key]=\"5\" )\n",
    "status": 0
  },
  {
    "source": "declare -Ai fd=([key]=5); declare -n ref='fd[$(declare -p fd >&2; printf key)]'; : {ref}<<< text; declare -p fd",
    "stdout": "declare -Ai fd=([key]=\"10\" )\n",
    "stderr": "declare -Ai fd=([key]=\"5\" )\n",
    "status": 0
  },
  {
    "source": "declare -ar fd;  : {fd[-1]}<<< text; declare -p fd",
    "stdout": "declare -ar fd\n",
    "stderr": "fd[-1]: bad array subscript\nfd[-1]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -ar fd; declare -n ref='fd[-1]'; : {ref}<<< text; declare -p fd",
    "stdout": "declare -ar fd\n",
    "stderr": "fd[-1]: bad array subscript\nref: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -a fd; readonly fd;  : {fd[-1]}<<< text; declare -p fd",
    "stdout": "declare -ar fd\n",
    "stderr": "fd[-1]: bad array subscript\nfd[-1]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -a fd; readonly fd; declare -n ref='fd[-1]'; : {ref}<<< text; declare -p fd",
    "stdout": "declare -ar fd\n",
    "stderr": "fd[-1]: bad array subscript\nref: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "readonly -a fd;  : {fd[-1]}<<< text; declare -p fd",
    "stdout": "declare -r fd\n",
    "stderr": "fd: readonly variable\nfd[-1]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "readonly -a fd; declare -n ref='fd[-1]'; : {ref}<<< text; declare -p fd",
    "stdout": "declare -r fd\n",
    "stderr": "fd: readonly variable\nref: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -ai fd=(5); trap 'declare -p fd' EXIT; : {fd[1/0]}<<< text; printf after",
    "stdout": "declare -a fd=([0]=\"5\")\n",
    "stderr": "1/0: division by 0 (error token is \"0\")\n",
    "status": 1
  },
  {
    "source": "declare -Ai fd=([key]=5); : {fd[$(declare -p fd >&2)]}<<< text; declare -p fd",
    "stdout": "declare -A fd=([key]=\"5\" )\n",
    "stderr": "declare -A fd=([key]=\"5\" )\nfd[$(declare -p fd 1>&2)]: bad array subscript\nfd[$(declare -p fd 1>&2)]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -ai fd=(5); f() { local -ai fd=(7); : {fd[$(declare -p fd >&2; printf 0)]}<<< text; declare -p fd; }; f; declare -p fd",
    "stdout": "declare -ai fd=([0]=\"10\")\ndeclare -ai fd=([0]=\"5\")\n",
    "stderr": "declare -a fd=([0]=\"7\")\n",
    "status": 0
  },
  {
    "source": "declare -ai fd=(5); (: {fd[$(declare -p fd >&2; printf 0)]}<<< text; declare -p fd); declare -p fd",
    "stdout": "declare -ai fd=([0]=\"10\")\ndeclare -ai fd=([0]=\"5\")\n",
    "stderr": "declare -a fd=([0]=\"5\")\n",
    "status": 0
  },
  {
    "source": "declare -ai fd=(5); : {fd}<<< text; read -u \"$fd\" value; : {fd[$(declare -p fd >&2; printf 0)]}>&-; declare -p fd; printf '%s' \"$value\"",
    "stdout": "declare -ai fd=([0]=\"10\")\ntext",
    "stderr": "declare -ai fd=([0]=\"10\")\n",
    "status": 0
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`descriptor integer attributes ${index}, restore=${restore}`, async () => {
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
