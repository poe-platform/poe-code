import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash outcomes; maintained tests do not start native processes.
const fixtures = [
  {
    "source": "set -a; a=one; declare -p a",
    "stdout": "declare -x a=\"one\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; declare a; declare -p a",
    "stdout": "declare -x a\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; f(){ local a; declare -p a; }; f",
    "stdout": "declare -- a\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; a=(one two); declare -p a",
    "stdout": "declare -a a=([0]=\"one\" [1]=\"two\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; ((a=2)); declare -p a",
    "stdout": "declare -x a=\"2\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; ((a++)); declare -p a",
    "stdout": "declare -x a=\"1\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; : ${a:=one}; declare -p a",
    "stdout": "declare -x a=\"one\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; read a <<<one; declare -p a",
    "stdout": "declare -x a=\"one\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; for a in one; do :; done; declare -p a",
    "stdout": "declare -x a=\"one\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; export -n a=one; declare -p a",
    "stdout": "declare -- a=\"one\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "a=one; set -a; declare -p a; a+=two; declare -p a",
    "stdout": "declare -- a=\"one\"\ndeclare -x a=\"onetwo\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "a=one; set -a; a=two :; declare -p a",
    "stdout": "declare -- a=\"one\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; exec {a}>/target; declare -p a; exec {a}>&-",
    "stdout": "declare -x a=\"10\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; declare -A a=([key]=value); declare -p a",
    "stdout": "declare -A a=([key]=\"value\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; f(){ :; }; declare -Fx f",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; a=old; f(){ local a=local; declare -p a; }; f; declare -p a",
    "stdout": "declare -x a=\"local\"\ndeclare -x a=\"old\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; f(){ :; }; export -pf",
    "stdout": "f () \n{ \n    :\n}\ndeclare -fx f\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; f(){ local a=one; declare -p a; }; f",
    "stdout": "declare -x a=\"one\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; f(){ local -a a=(one); declare -p a; }; f",
    "stdout": "declare -a a=([0]=\"one\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; declare -a a; declare -p a; a[2]=two; declare -p a",
    "stdout": "declare -a a\ndeclare -a a=([2]=\"two\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; a=one; a=(two); declare -p a",
    "stdout": "declare -ax a=([0]=\"two\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "a=(one); set -a; a=two; declare -p a",
    "stdout": "declare -ax a=([0]=\"two\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; declare -g a=one; declare -p a",
    "stdout": "declare -x a=\"one\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; f(){ declare a; declare -p a; }; f",
    "stdout": "declare -- a\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; read -a a <<<\"one two\"; declare -p a",
    "stdout": "declare -a a=([0]=\"one\" [1]=\"two\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; a=one; read -a a <<<\"one two\"; declare -p a",
    "stdout": "declare -ax a=([0]=\"one\" [1]=\"two\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; declare a=one; declare +x a=two; declare -p a",
    "stdout": "declare -x a=\"two\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; f(){ local a=one; local +x a=two; declare -p a; }; f",
    "stdout": "declare -x a=\"two\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; unset PWD; cd /; declare -p PWD OLDPWD",
    "stdout": "declare -x PWD=\"/\"\ndeclare -x OLDPWD\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; a[0]=one; declare -p a; ((a[0]++)); declare -p a",
    "stdout": "declare -a a=([0]=\"one\")\ndeclare -a a=([0]=\"1\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "a=old; set -a; declare a; declare -p a",
    "stdout": "declare -- a=\"old\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; declare +x a; declare -p a",
    "stdout": "declare -- a\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "a=old; export a; set -a; declare +x a; declare -p a",
    "stdout": "declare -- a=\"old\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "a=old; set -a; a=prefix declare a; declare -p a",
    "stdout": "declare -- a=\"old\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "a=old; set -a; a=prefix declare a=new; declare -p a",
    "stdout": "declare -- a=\"old\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "a=old; set -a; f(){ local a; declare -p a; }; f; declare -p a",
    "stdout": "declare -- a\ndeclare -- a=\"old\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; declare -a a=word; declare -p a",
    "stdout": "declare -a a=([0]=\"word\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; a=(old); declare a=word; declare -p a",
    "stdout": "declare -a a=([0]=\"word\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; a=(old); declare -a a=word; declare -p a",
    "stdout": "declare -a a=([0]=\"word\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; f(){ local -a a=word; declare -p a; }; f",
    "stdout": "declare -a a=([0]=\"word\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; a=(old); read a <<<word; declare -p a",
    "stdout": "declare -ax a=([0]=\"word\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; a=(old); for a in word; do :; done; declare -p a",
    "stdout": "declare -ax a=([0]=\"word\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; a=(old); : ${a:=word}; declare -p a",
    "stdout": "declare -a a=([0]=\"old\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; a=; : ${a:=word}; declare -p a",
    "stdout": "declare -x a=\"word\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "export -n PWD OLDPWD; cd /; declare -p PWD OLDPWD",
    "stdout": "declare -- PWD=\"/\"\ndeclare -- OLDPWD=\"/\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "unset PWD OLDPWD; cd /; declare -p PWD OLDPWD",
    "stdout": "declare -- PWD=\"/\"\ndeclare -- OLDPWD\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; unset PWD OLDPWD; cd /; declare -p PWD OLDPWD",
    "stdout": "declare -x PWD=\"/\"\ndeclare -x OLDPWD\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; a=one; set +a; b=two; declare -p a b",
    "stdout": "declare -x a=\"one\"\ndeclare -- b=\"two\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; a=(zero); : ${a[1]:=one}; declare -p a",
    "stdout": "declare -a a=([0]=\"zero\" [1]=\"one\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; a=one b=${a@a}; declare -p a b",
    "stdout": "declare -x a=\"one\"\ndeclare -x b=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "a=old; set -a; a=one b=${a@a} declare -p a b; declare -p a",
    "stdout": "declare -x a=\"one\"\ndeclare -x b=\"x\"\ndeclare -- a=\"old\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; a=(one) b=${a@a}; declare -p a b",
    "stdout": "declare -a a=([0]=\"one\")\ndeclare -x b=\"a\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; a=one a=(two) b=${a@a}; declare -p a b",
    "stdout": "declare -ax a=([0]=\"two\")\ndeclare -x b=\"ax\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; a=(one) a=two b=${a@a}; declare -p a b",
    "stdout": "declare -ax a=([0]=\"two\")\ndeclare -x b=\"ax\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "a=; set -a; a=one b=$(declare -p a); declare -p a b",
    "stdout": "declare -x a=\"one\"\ndeclare -x b=\"declare -x a=\\\"one\\\"\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "a=old; set -a; a=one b=$((a=3)); declare -p a b",
    "stdout": "declare -x a=\"3\"\ndeclare -x b=\"3\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "a=; set -a; a=prefix b=${a:=one} :; declare -p a",
    "stdout": "declare -- a=\"\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; f(){ local a=one; set +a; }; f; b=two; declare -p b",
    "stdout": "declare -- b=\"two\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; declare -g a; declare -p a",
    "stdout": "declare -x a\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "a=old; f(){ local a=local; set -a; declare -g a=new; declare -p a; }; f; declare -p a",
    "stdout": "declare -- a=\"local\"\ndeclare -x a=\"new\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "a=old; f(){ local a=local; set -a; declare -g +x a=new; declare -p a; }; f; declare -p a",
    "stdout": "declare -- a=\"local\"\ndeclare -x a=\"new\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "a=old; f(){ local a=local; set -a; declare -g +x a; declare -p a; }; f; declare -p a",
    "stdout": "declare -- a=\"local\"\ndeclare -- a=\"old\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; a=one b=$(set +a; c=two; declare -p a c); declare -p a b",
    "stdout": "declare -x a=\"one\"\ndeclare -x b=$'declare -x a=\"one\"\\ndeclare -- c=\"two\"'\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; shopt -qo allexport; printf \"<%s>\\n\" \"$?\"; set +o allexport; shopt -qo allexport; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<0>\n<1>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; a=one b=$(set +a; a=other; declare -p a); declare -p a b",
    "stdout": "declare -x a=\"one\"\ndeclare -x b=\"declare -x a=\\\"other\\\"\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; (set +a; a=one; declare -p a); a=two; declare -p a",
    "stdout": "declare -- a=\"one\"\ndeclare -x a=\"two\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "(set -a; f(){ :; }); export -pf",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "value=$(set -a; f(){ :; }); export -pf",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; f(){ :; }; set +a; f(){ : changed; }; export -pf",
    "stdout": "f () \n{ \n    : changed\n}\ndeclare -fx f\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; f(){ local a; a=one; declare -p a; }; f; a=global; declare -p a",
    "stdout": "declare -x a=\"one\"\ndeclare -x a=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "a=global; f(){ set -a; local a; a=local; declare -p a; }; f; declare -p a",
    "stdout": "declare -x a=\"local\"\ndeclare -- a=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; a=(old); ((a++)); declare -p a",
    "stdout": "declare -a a=([0]=\"1\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; a=(\"\"); : ${a:=one}; declare -p a",
    "stdout": "declare -ax a=([0]=\"one\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; a=old; a=prefix read a <<<value; declare -p a",
    "stdout": "declare -x a=\"old\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "a=old; set -a; a=prefix read a <<<value; declare -p a",
    "stdout": "declare -- a=\"old\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "a=old; set -a; a=prefix read b <<<$((a=2)); declare -p a b",
    "stdout": "declare -x a=\"2\"\ndeclare -x b=\"2\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; declare a b=${a@a}; declare -p a b",
    "stdout": "declare -x a\ndeclare -x b=\"\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; a=one; declare +x a=two b=${a@a}; declare -p a b",
    "stdout": "declare -x a=\"two\"\ndeclare -x b=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; unset PWD OLDPWD; PWD=temporary cd /; declare -p PWD OLDPWD",
    "stdout": "declare -x PWD=\"/\"\ndeclare -x OLDPWD=\"temporary\"\n",
    "stderr": "",
    "status": 0
  }
];

for (const fixture of fixtures) test('automatic export survives every checkpoint: ' + fixture.source, async () => {
  for (const restore of [false, true]) {
    const fs = createMemoryFuseFileSystem();
    const commands = new CommandRegistry([{ name: 'printf', execute: async context => {
      assert.equal(context.args[0], '<%s>\\n');
      await context.stdout.write(new TextEncoder().encode(context.args.slice(1).map(arg => '<' + arg + '>\n').join('')));
      return { exitCode: 0 };
    } }]);
    let execution = new DurableExecution(fixture.source, { fs, commands, env: { PWD: '/' } });
    try {
      for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
      }
      assert.equal(execution.executionState, 'finished');
      assert.equal(execution.result.exitCode, fixture.status);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
      assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    } finally { await fs.destroy(); }
  }
});
