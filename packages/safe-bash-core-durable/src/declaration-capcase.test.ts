import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded Bash results; reference commands are not run by the test suite.
const cases = [
  {
    "source": "declare -c x=\"hELLO wORLD\"; declare -p x; printf \"%s|%s\" \"${x@a}\" \"${x@A}\"",
    "stdout": "declare -c x=\"Hello world\"\nc|declare -c x='Hello world'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c x=\"\u00c9COLE STRA\u00dfE\"; declare -p x; printf \"%s|%s\" \"${x@a}\" \"${x@A}\"",
    "stdout": "declare -c x=\"\u00c9cole stra\u00dfe\"\nc|declare -c x='\u00c9cole stra\u00dfe'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c x=\"a-b_C.d\"; declare -p x; printf \"%s|%s\" \"${x@a}\" \"${x@A}\"",
    "stdout": "declare -c x=\"A-b_c.d\"\nc|declare -c x='A-b_c.d'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -lc x=\"hELLO wORLD\"; declare -p x; printf \"%s|%s\" \"${x@a}\" \"${x@A}\"",
    "stdout": "declare -- x=\"hELLO wORLD\"\n|x='hELLO wORLD'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -lc x=\"\u00c9COLE STRA\u00dfE\"; declare -p x; printf \"%s|%s\" \"${x@a}\" \"${x@A}\"",
    "stdout": "declare -- x=\"\u00c9COLE STRA\u00dfE\"\n|x='\u00c9COLE STRA\u00dfE'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -lc x=\"a-b_C.d\"; declare -p x; printf \"%s|%s\" \"${x@a}\" \"${x@A}\"",
    "stdout": "declare -- x=\"a-b_C.d\"\n|x='a-b_C.d'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -cl x=\"hELLO wORLD\"; declare -p x; printf \"%s|%s\" \"${x@a}\" \"${x@A}\"",
    "stdout": "declare -- x=\"hELLO wORLD\"\n|x='hELLO wORLD'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -cl x=\"\u00c9COLE STRA\u00dfE\"; declare -p x; printf \"%s|%s\" \"${x@a}\" \"${x@A}\"",
    "stdout": "declare -- x=\"\u00c9COLE STRA\u00dfE\"\n|x='\u00c9COLE STRA\u00dfE'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -cl x=\"a-b_C.d\"; declare -p x; printf \"%s|%s\" \"${x@a}\" \"${x@A}\"",
    "stdout": "declare -- x=\"a-b_C.d\"\n|x='a-b_C.d'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -uc x=\"hELLO wORLD\"; declare -p x; printf \"%s|%s\" \"${x@a}\" \"${x@A}\"",
    "stdout": "declare -- x=\"hELLO wORLD\"\n|x='hELLO wORLD'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -uc x=\"\u00c9COLE STRA\u00dfE\"; declare -p x; printf \"%s|%s\" \"${x@a}\" \"${x@A}\"",
    "stdout": "declare -- x=\"\u00c9COLE STRA\u00dfE\"\n|x='\u00c9COLE STRA\u00dfE'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -uc x=\"a-b_C.d\"; declare -p x; printf \"%s|%s\" \"${x@a}\" \"${x@A}\"",
    "stdout": "declare -- x=\"a-b_C.d\"\n|x='a-b_C.d'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -cu x=\"hELLO wORLD\"; declare -p x; printf \"%s|%s\" \"${x@a}\" \"${x@A}\"",
    "stdout": "declare -- x=\"hELLO wORLD\"\n|x='hELLO wORLD'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -cu x=\"\u00c9COLE STRA\u00dfE\"; declare -p x; printf \"%s|%s\" \"${x@a}\" \"${x@A}\"",
    "stdout": "declare -- x=\"\u00c9COLE STRA\u00dfE\"\n|x='\u00c9COLE STRA\u00dfE'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -cu x=\"a-b_C.d\"; declare -p x; printf \"%s|%s\" \"${x@a}\" \"${x@A}\"",
    "stdout": "declare -- x=\"a-b_C.d\"\n|x='a-b_C.d'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -luc x=\"hELLO wORLD\"; declare -p x; printf \"%s|%s\" \"${x@a}\" \"${x@A}\"",
    "stdout": "declare -- x=\"hELLO wORLD\"\n|x='hELLO wORLD'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -luc x=\"\u00c9COLE STRA\u00dfE\"; declare -p x; printf \"%s|%s\" \"${x@a}\" \"${x@A}\"",
    "stdout": "declare -- x=\"\u00c9COLE STRA\u00dfE\"\n|x='\u00c9COLE STRA\u00dfE'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -luc x=\"a-b_C.d\"; declare -p x; printf \"%s|%s\" \"${x@a}\" \"${x@A}\"",
    "stdout": "declare -- x=\"a-b_C.d\"\n|x='a-b_C.d'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -cul x=\"hELLO wORLD\"; declare -p x; printf \"%s|%s\" \"${x@a}\" \"${x@A}\"",
    "stdout": "declare -- x=\"hELLO wORLD\"\n|x='hELLO wORLD'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -cul x=\"\u00c9COLE STRA\u00dfE\"; declare -p x; printf \"%s|%s\" \"${x@a}\" \"${x@A}\"",
    "stdout": "declare -- x=\"\u00c9COLE STRA\u00dfE\"\n|x='\u00c9COLE STRA\u00dfE'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -cul x=\"a-b_C.d\"; declare -p x; printf \"%s|%s\" \"${x@a}\" \"${x@A}\"",
    "stdout": "declare -- x=\"a-b_C.d\"\n|x='a-b_C.d'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=hELLO; declare -c x; declare -p x; x+=wORLD; declare -p x",
    "stdout": "declare -c x=\"hELLO\"\ndeclare -c x=\"Helloworld\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c x=hELLO; declare +c x; x=wORLD; declare -p x",
    "stdout": "declare -- x=\"wORLD\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=hELLO; declare -c x; x=wORLD; declare -p x",
    "stdout": "declare -c x=\"World\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=hELLO; declare -c x; x=wORLD; declare -p x",
    "stdout": "declare -c x=\"World\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c x=hELLO; declare -l x; x=wORLD; declare -p x",
    "stdout": "declare -l x=\"world\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c x=hELLO; declare -u x; x=wORLD; declare -p x",
    "stdout": "declare -u x=\"WORLD\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c x=hELLO; declare +l x; x=wORLD; declare -p x",
    "stdout": "declare -c x=\"World\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c x=hELLO; declare +u x; x=wORLD; declare -p x",
    "stdout": "declare -c x=\"World\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c +c x=hELLO; declare -p x",
    "stdout": "declare -- x=\"hELLO\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c x=hELLO; read x <<<wORLD; declare -p x",
    "stdout": "declare -c x=\"World\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c x=hELLO; printf -v x %s wORLD; declare -p x",
    "stdout": "declare -c x=\"World\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c x=hELLO; mapfile -t x <<<wORLD; declare -p x",
    "stdout": "declare -ac x=([0]=\"World\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c x; printf \"%s|%s\" \"${x:=hELLO}\" \"$x\"",
    "stdout": "Hello|Hello",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c x=hELLO; declare -n r=x; r=wORLD; declare -p x r",
    "stdout": "declare -c x=\"World\"\ndeclare -n r=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ac x=(hELLO wORLD); x[0]+=tHERE; declare -p x",
    "stdout": "declare -ac x=([0]=\"Hellothere\" [1]=\"World\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -Ac x=([Key]=hELLO); x[Key]+=tHERE; declare -p x",
    "stdout": "declare -Ac x=([Key]=\"Hellothere\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ac x=(hELLO wORLD); printf \"%s|%s\" \"${x[@]@a}\" \"${x[@]@A}\"",
    "stdout": "ac|acdeclare|-acx=([0]=\"Hello\" [1]=\"World\")|",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -Ac x=([Key]=hELLO); printf \"%s|%s\" \"${x[@]@a}\" \"${x[@]@A}\"",
    "stdout": "Ac|declare-Ac|x=([Key]=\"Hello\" )",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c x=hELLO; f(){ local x=wORLD; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"wORLD\"\ndeclare -c x=\"Hello\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c x=hELLO; f(){ local -I x; x=wORLD; declare -p x; }; f; declare -p x",
    "stdout": "declare -c x=\"World\"\ndeclare -c x=\"Hello\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c x=hELLO; f(){ local x=wORLD; declare -gc x=tHERE; }; f; declare -p x",
    "stdout": "declare -c x=\"There\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c x=hELLO; (declare -u x=wORLD); x=tHERE; declare -p x",
    "stdout": "declare -c x=\"There\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c x=hELLO; value=$(declare -u x=wORLD); x=tHERE; declare -p x",
    "stdout": "declare -c x=\"There\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c x=hELLO; { declare -u x=wORLD; } | :; x=tHERE; declare -p x",
    "stdout": "declare -c x=\"There\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c x=hELLO; { declare -u x=wORLD; } & wait; x=tHERE; declare -p x",
    "stdout": "declare -c x=\"There\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c x=hELLO; x=wORLD eval 'declare -p x'; declare -p x",
    "stdout": "declare -x x=\"wORLD\"\ndeclare -c x=\"Hello\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c x=hELLO; x=wORLD declare -l x=tHERE; declare -p x",
    "stdout": "declare -c x=\"Hello\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c x=hELLO; x=wORLD readonly x; declare -p x",
    "stdout": "declare -rxc x=\"World\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c x=hELLO; x=wORLD declare -r x; declare -p x",
    "stdout": "declare -rxc x=\"World\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ :; }; declare -fc f; declare -pF f; declare -f +c f; declare -pF f",
    "stdout": "declare -fc f\ndeclare -f f\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ :; }; declare -fc f; declare -fl f; declare -pF f",
    "stdout": "declare -fl f\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ :; }; declare -fc f; declare -fc; declare -F",
    "stdout": "f () \n{ \n    :\n}\ndeclare -fc f\ndeclare -fc f\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c x=hELLO; declare -c",
    "stdout": "declare -c x=\"Hello\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -c __proto__=hELLO constructor=wORLD; declare -p __proto__ constructor",
    "stdout": "declare -c __proto__=\"Hello\"\ndeclare -c constructor=\"World\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C; declare -c x=$'a\\xffBC\\xc3\\x89D'; printf \"%s\" \"$x\"",
    "stdout": [
      65,
      255,
      98,
      99,
      195,
      137,
      100
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C; declare -c x=$'\\xffaBC'; printf \"%s\" \"$x\"",
    "stdout": [
      255,
      97,
      98,
      99
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C; declare -c x=$'\\xc3aBC'; printf \"%s\" \"$x\"",
    "stdout": [
      195,
      97,
      98,
      99
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C; declare -c x=$'\\xc3\\xa9COLE'; printf \"%s\" \"$x\"",
    "stdout": [
      195,
      169,
      99,
      111,
      108,
      101
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C; declare -c x='\u00e9COLE STRA\u00dfE'; printf \"%s\" \"$x\"",
    "stdout": [
      195,
      169,
      99,
      111,
      108,
      101,
      32,
      115,
      116,
      114,
      97,
      195,
      159,
      101
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C; declare -c x='hELLO wORLD'; printf \"%s\" \"$x\"",
    "stdout": [
      72,
      101,
      108,
      108,
      111,
      32,
      119,
      111,
      114,
      108,
      100
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C; declare -c x=' hELLO'; printf \"%s\" \"$x\"",
    "stdout": [
      32,
      104,
      101,
      108,
      108,
      111
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C; declare -c x=''; printf \"%s\" \"$x\"",
    "stdout": [],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C.utf8; declare -c x=$'a\\xffBC\\xc3\\x89D'; printf \"%s\" \"$x\"",
    "stdout": [
      65,
      255,
      98,
      99,
      195,
      169,
      100
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C.utf8; declare -c x=$'\\xffaBC'; printf \"%s\" \"$x\"",
    "stdout": [
      255,
      97,
      98,
      99
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C.utf8; declare -c x=$'\\xc3aBC'; printf \"%s\" \"$x\"",
    "stdout": [
      195,
      97,
      98,
      99
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C.utf8; declare -c x=$'\\xc3\\xa9COLE'; printf \"%s\" \"$x\"",
    "stdout": [
      195,
      137,
      99,
      111,
      108,
      101
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C.utf8; declare -c x='\u00e9COLE STRA\u00dfE'; printf \"%s\" \"$x\"",
    "stdout": [
      195,
      137,
      99,
      111,
      108,
      101,
      32,
      115,
      116,
      114,
      97,
      195,
      159,
      101
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C.utf8; declare -c x='hELLO wORLD'; printf \"%s\" \"$x\"",
    "stdout": [
      72,
      101,
      108,
      108,
      111,
      32,
      119,
      111,
      114,
      108,
      100
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C.utf8; declare -c x=' hELLO'; printf \"%s\" \"$x\"",
    "stdout": [
      32,
      104,
      101,
      108,
      108,
      111
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C.utf8; declare -c x=''; printf \"%s\" \"$x\"",
    "stdout": [],
    "stderr": "",
    "status": 0
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`capitalization attribute ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, env: { LC_ALL: 'C.utf8' }, limits: { maxPipelineBytes: 2 } });
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(typeof fixture.stdout === 'string' ? new TextDecoder().decode(execution.result.stdout) : Array.from(execution.result.stdout), fixture.stdout, fixture.source);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr, fixture.source);
    assert.equal(execution.result.exitCode, fixture.status, fixture.source);
  } finally { await fs.destroy(); }
});

