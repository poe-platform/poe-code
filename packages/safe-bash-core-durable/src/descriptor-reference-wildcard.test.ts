import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded Bash results; reference commands are not run by the test suite.
const cases = [
  {
    "source": "key=@; declare -A arr=([slot]=old); f(){ local -n fd='arr[@]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" )\ndeclare -n fd=\"arr[@]\"\n",
    "stderr": "arr[@]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); f(){ local -n fd='arr[*]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" )\ndeclare -n fd=\"arr[*]\"\n",
    "stderr": "arr[*]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); f(){ local -n fd='arr[\"@\"]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" [\"@\"]=\"10\" )\ndeclare -n fd=\"arr[\\\"@\\\"]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); f(){ local -n fd='arr[\"*\"]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" [\"*\"]=\"10\" )\ndeclare -n fd=\"arr[\\\"*\\\"]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); f(){ local -n fd='arr[$key]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" [\"@\"]=\"10\" )\ndeclare -n fd=\"arr[\\$key]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); f(){ local -n fd='arr[\"$key\"]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" [\"@\"]=\"10\" )\ndeclare -n fd=\"arr[\\\"\\$key\\\"]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); f(){ local -n fd='arr[\"\"]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" )\ndeclare -n fd=\"arr[\\\"\\\"]\"\n",
    "stderr": "arr[\"\"]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); readonly arr; f(){ local -n fd='arr[@]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -Ar arr=([slot]=\"old\" )\ndeclare -n fd=\"arr[@]\"\n",
    "stderr": "arr[@]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); readonly arr; f(){ local -n fd='arr[*]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -Ar arr=([slot]=\"old\" )\ndeclare -n fd=\"arr[*]\"\n",
    "stderr": "arr[*]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); readonly arr; f(){ local -n fd='arr[\"@\"]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -Ar arr=([slot]=\"old\" )\ndeclare -n fd=\"arr[\\\"@\\\"]\"\n",
    "stderr": "arr: readonly variable\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); readonly arr; f(){ local -n fd='arr[\"*\"]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -Ar arr=([slot]=\"old\" )\ndeclare -n fd=\"arr[\\\"*\\\"]\"\n",
    "stderr": "arr: readonly variable\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); readonly arr; f(){ local -n fd='arr[$key]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -Ar arr=([slot]=\"old\" )\ndeclare -n fd=\"arr[\\$key]\"\n",
    "stderr": "arr: readonly variable\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); readonly arr; f(){ local -n fd='arr[\"$key\"]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -Ar arr=([slot]=\"old\" )\ndeclare -n fd=\"arr[\\\"\\$key\\\"]\"\n",
    "stderr": "arr: readonly variable\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); readonly arr; f(){ local -n fd='arr[\"\"]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -Ar arr=([slot]=\"old\" )\ndeclare -n fd=\"arr[\\\"\\\"]\"\n",
    "stderr": "arr[\"\"]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); declare -n root=arr; f(){ local -n fd='root[@]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" )\ndeclare -n fd=\"root[@]\"\n",
    "stderr": "root[@]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); declare -n root=arr; f(){ local -n fd='root[*]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" )\ndeclare -n fd=\"root[*]\"\n",
    "stderr": "root[*]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); declare -n root=arr; f(){ local -n fd='root[\"@\"]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" [\"@\"]=\"10\" )\ndeclare -n fd=\"root[\\\"@\\\"]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); declare -n root=arr; f(){ local -n fd='root[\"*\"]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" [\"*\"]=\"10\" )\ndeclare -n fd=\"root[\\\"*\\\"]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); declare -n root=arr; f(){ local -n fd='root[$key]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" [\"@\"]=\"10\" )\ndeclare -n fd=\"root[\\$key]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); declare -n root=arr; f(){ local -n fd='root[\"$key\"]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" [\"@\"]=\"10\" )\ndeclare -n fd=\"root[\\\"\\$key\\\"]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); declare -n root=arr; f(){ local -n fd='root[\"\"]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" )\ndeclare -n fd=\"root[\\\"\\\"]\"\n",
    "stderr": "root[\"\"]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); readonly arr; declare -n root=arr; f(){ local -n fd='root[@]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -Ar arr=([slot]=\"old\" )\ndeclare -n fd=\"root[@]\"\n",
    "stderr": "root[@]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); readonly arr; declare -n root=arr; f(){ local -n fd='root[*]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -Ar arr=([slot]=\"old\" )\ndeclare -n fd=\"root[*]\"\n",
    "stderr": "root[*]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); readonly arr; declare -n root=arr; f(){ local -n fd='root[\"@\"]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -Ar arr=([slot]=\"old\" )\ndeclare -n fd=\"root[\\\"@\\\"]\"\n",
    "stderr": "root: readonly variable\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); readonly arr; declare -n root=arr; f(){ local -n fd='root[\"*\"]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -Ar arr=([slot]=\"old\" )\ndeclare -n fd=\"root[\\\"*\\\"]\"\n",
    "stderr": "root: readonly variable\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); readonly arr; declare -n root=arr; f(){ local -n fd='root[$key]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -Ar arr=([slot]=\"old\" )\ndeclare -n fd=\"root[\\$key]\"\n",
    "stderr": "root: readonly variable\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); readonly arr; declare -n root=arr; f(){ local -n fd='root[\"$key\"]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -Ar arr=([slot]=\"old\" )\ndeclare -n fd=\"root[\\\"\\$key\\\"]\"\n",
    "stderr": "root: readonly variable\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "key=@; declare -A arr=([slot]=old); readonly arr; declare -n root=arr; f(){ local -n fd='root[\"\"]'; : {fd}<<< text; declare -p arr fd; }; f",
    "stdout": "declare -Ar arr=([slot]=\"old\" )\ndeclare -n fd=\"root[\\\"\\\"]\"\n",
    "stderr": "root[\"\"]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`descriptor reference wildcard ${index}, restore=${restore}`, async () => {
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
