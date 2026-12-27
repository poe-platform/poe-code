import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded Bash results. nativeFailure cases retain array data where Bash 5.2
// crashes or exposes stale memory. Reference commands are never run by tests.
const cases = [
  {
    "source": "x=old; x=3+4 readonly x; declare -p x",
    "stdout": "declare -rx x=\"3+4\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; x=3+4 readonly x=LaSt; declare -p x",
    "stdout": "declare -rx x=\"LaSt\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; x=3+4 readonly x; declare -p x",
    "stdout": "declare -irx x=\"7\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; x=3+4 readonly x=LaSt; declare -p x",
    "stdout": "declare -irx x=\"0\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -a x=(one two); x=3+4 readonly x; declare -p x",
    "stdout": "declare -arx x=([0]=\"3+4\" [1]=\"two\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -a x=(one two); x=3+4 readonly x=LaSt; declare -p x",
    "stdout": "declare -arx x=([0]=\"LaSt\" [1]=\"two\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A x=([0]=one [key]=two); x=3+4 readonly x; declare -p x",
    "stdout": "declare -Arx x=([0]=\"3+4\" [key]=\"two\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A x=([0]=one [key]=two); x=3+4 readonly x=LaSt; declare -p x",
    "stdout": "declare -Arx x=([0]=\"LaSt\" [key]=\"two\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; x=3+4 readonly x; declare -p x",
    "stdout": "declare -rxl x=\"3+4\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; x=3+4 readonly x=LaSt; declare -p x",
    "stdout": "declare -rxl x=\"last\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; x=3+4 readonly x; declare -p x",
    "stdout": "declare -rxu x=\"3+4\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; x=3+4 readonly x=LaSt; declare -p x",
    "stdout": "declare -rxu x=\"LAST\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; x=3+4 declare -r x; declare -p x",
    "stdout": "declare -rx x=\"3+4\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; x=3+4 declare -r x=LaSt; declare -p x",
    "stdout": "declare -rx x=\"LaSt\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; x=3+4 declare -r x; declare -p x",
    "stdout": "declare -irx x=\"7\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; x=3+4 declare -r x=LaSt; declare -p x",
    "stdout": "declare -irx x=\"0\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -a x=(one two); x=3+4 declare -r x; declare -p x",
    "stdout": "declare -arx x=([0]=\"3+4\" [1]=\"two\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -a x=(one two); x=3+4 declare -r x=LaSt; declare -p x",
    "stdout": "declare -arx x=([0]=\"LaSt\" [1]=\"two\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A x=([0]=one [key]=two); x=3+4 declare -r x; declare -p x",
    "stdout": "declare -Arx x=([0]=\"3+4\" [key]=\"two\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A x=([0]=one [key]=two); x=3+4 declare -r x=LaSt; declare -p x",
    "stdout": "declare -Arx x=([0]=\"LaSt\" [key]=\"two\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; x=3+4 declare -r x; declare -p x",
    "stdout": "declare -rxl x=\"3+4\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; x=3+4 declare -r x=LaSt; declare -p x",
    "stdout": "declare -rxl x=\"last\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; x=3+4 declare -r x; declare -p x",
    "stdout": "declare -rxu x=\"3+4\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; x=3+4 declare -r x=LaSt; declare -p x",
    "stdout": "declare -rxu x=\"LAST\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; x=3+4 typeset -r x; declare -p x",
    "stdout": "declare -rx x=\"3+4\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; x=3+4 typeset -r x=LaSt; declare -p x",
    "stdout": "declare -rx x=\"LaSt\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; x=3+4 typeset -r x; declare -p x",
    "stdout": "declare -irx x=\"7\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; x=3+4 typeset -r x=LaSt; declare -p x",
    "stdout": "declare -irx x=\"0\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -a x=(one two); x=3+4 typeset -r x; declare -p x",
    "stdout": "declare -arx x=([0]=\"3+4\" [1]=\"two\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -a x=(one two); x=3+4 typeset -r x=LaSt; declare -p x",
    "stdout": "declare -arx x=([0]=\"LaSt\" [1]=\"two\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A x=([0]=one [key]=two); x=3+4 typeset -r x; declare -p x",
    "stdout": "declare -Arx x=([0]=\"3+4\" [key]=\"two\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A x=([0]=one [key]=two); x=3+4 typeset -r x=LaSt; declare -p x",
    "stdout": "declare -Arx x=([0]=\"LaSt\" [key]=\"two\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; x=3+4 typeset -r x; declare -p x",
    "stdout": "declare -rxl x=\"3+4\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; x=3+4 typeset -r x=LaSt; declare -p x",
    "stdout": "declare -rxl x=\"last\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; x=3+4 typeset -r x; declare -p x",
    "stdout": "declare -rxu x=\"3+4\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; x=3+4 typeset -r x=LaSt; declare -p x",
    "stdout": "declare -rxu x=\"LAST\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; x=3+4 declare -x x; declare -p x",
    "stdout": "declare -x x=\"3+4\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; x=3+4 declare -x x=LaSt; declare -p x",
    "stdout": "declare -x x=\"LaSt\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; x=3+4 declare -x x; declare -p x",
    "stdout": "declare -ix x=\"7\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; x=3+4 declare -x x=LaSt; declare -p x",
    "stdout": "declare -ix x=\"0\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -a x=(one two); x=3+4 declare -x x; declare -p x",
    "stdout": "declare -ax x=([0]=\"3+4\" [1]=\"two\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -a x=(one two); x=3+4 declare -x x=LaSt; declare -p x",
    "stdout": "declare -ax x=([0]=\"LaSt\" [1]=\"two\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A x=([0]=one [key]=two); x=3+4 declare -x x; declare -p x",
    "stdout": "declare -Ax x=([0]=\"3+4\" [key]=\"two\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A x=([0]=one [key]=two); x=3+4 declare -x x=LaSt; declare -p x",
    "stdout": "declare -Ax x=([0]=\"LaSt\" [key]=\"two\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; x=3+4 declare -x x; declare -p x",
    "stdout": "declare -xl x=\"3+4\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; x=3+4 declare -x x=LaSt; declare -p x",
    "stdout": "declare -xl x=\"last\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; x=3+4 declare -x x; declare -p x",
    "stdout": "declare -xu x=\"3+4\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; x=3+4 declare -x x=LaSt; declare -p x",
    "stdout": "declare -xu x=\"LAST\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; x=3+4 readonly x+=5; declare -p x",
    "stdout": "declare -irx x=\"5\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; count=0; x=\"count++\" readonly x; declare -p x count",
    "stdout": "declare -irx x=\"0\"\ndeclare -- count=\"1\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; count=0; x=3+4 readonly x=\"count++\"; declare -p x count",
    "stdout": "declare -irx x=\"1\"\ndeclare -- count=\"2\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -a x=(one two); x=three readonly -a x; declare -p x",
    "stdout": "declare -arx x=([0]=\"three\" [1]=\"two\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -a x=(one two); x=three readonly -a x=four; declare -p x",
    "stdout": "declare -arx x=([0]=\"four\" [1]=\"two\")\n",
    "stderr": "x: readonly variable\n",
    "status": 0
  },
  {
    "source": "declare -A x=([0]=one [key]=two); x=three readonly -A x; declare -p x",
    "stdout": "declare -Arx x=([0]=\"three\" [key]=\"two\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A x=([0]=one [key]=two); x=three readonly -A x=four; declare -p x",
    "stdout": "declare -Arx x=([0]=\"four\" [key]=\"two\" )\n",
    "stderr": "x: readonly variable\n",
    "status": 0
  },
  {
    "source": "x=old; x=new readonly x bad-name y=value; printf \"status:%s\\n\" \"$?\"; declare -p x y",
    "stdout": "status:1\ndeclare -rx x=\"new\"\ndeclare -r y=\"value\"\n",
    "stderr": "readonly: `bad-name': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "declare -r x=old; x=new readonly x; printf \"status:%s\\n\" \"$?\"; declare -p x",
    "stdout": "status:0\ndeclare -r x=\"old\"\n",
    "stderr": "x: readonly variable\n",
    "status": 0
  },
  {
    "source": "x=old; f() { local x=local; x=new readonly x; declare -p x; }; f; declare -p x",
    "stdout": "declare -rx x=\"new\"\ndeclare -- x=\"old\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; f() { x=new readonly x; declare -p x; }; f; declare -p x",
    "stdout": "declare -rx x=\"new\"\ndeclare -rx x=\"new\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; (x=3+4 readonly x; declare -p x); declare -p x",
    "stdout": "declare -irx x=\"7\"\ndeclare -i x=\"2\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; value=$(x=3+4 readonly x; declare -p x); printf \"%s\\n\" \"$value\"; declare -p x",
    "stdout": "declare -irx x=\"7\"\ndeclare -i x=\"2\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; { x=3+4 readonly x; declare -p x; } & wait; declare -p x",
    "stdout": "declare -irx x=\"7\"\ndeclare -i x=\"2\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; x=3+4 readonly x | :; declare -p x",
    "stdout": "declare -i x=\"2\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; x=new readonly x x; declare -p x",
    "stdout": "declare -rx x=\"new\"\n",
    "stderr": "x: readonly variable\n",
    "status": 0
  },
  {
    "source": "declare -i x=2; x=3+4 declare -r x+=5; declare -p x",
    "stdout": "declare -irx x=\"48\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; count=0; x=\"count++\" declare -r x; declare -p x count",
    "stdout": "declare -irx x=\"1\"\ndeclare -- count=\"2\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; count=0; x=3+4 declare -r x=\"count++\"; declare -p x count",
    "stdout": "declare -irx x=\"1\"\ndeclare -- count=\"2\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -a x=(one two); x=three declare -r -a x; declare -p x",
    "stdout": "declare -arx x=([0]=\"three\" [1]=\"two\")\n",
    "stderr": "",
    "status": 0,
    "nativeFailure": true
  },
  {
    "source": "declare -a x=(one two); x=three declare -r -a x=four; declare -p x",
    "stdout": "declare -arx x=([0]=\"four\" [1]=\"two\")\n",
    "stderr": "",
    "status": 0,
    "nativeFailure": true
  },
  {
    "source": "declare -A x=([0]=one [key]=two); x=three declare -r -A x; declare -p x",
    "stdout": "declare -Arx x=([0]=\"three\" [key]=\"two\" )\n",
    "stderr": "",
    "status": 0,
    "nativeFailure": true
  },
  {
    "source": "declare -A x=([0]=one [key]=two); x=three declare -r -A x=four; declare -p x",
    "stdout": "declare -Arx x=([0]=\"four\" [key]=\"two\" )\n",
    "stderr": "",
    "status": 0,
    "nativeFailure": true
  },
  {
    "source": "x=old; x=new declare -r x bad-name y=value; printf \"status:%s\\n\" \"$?\"; declare -p x y",
    "stdout": "status:1\ndeclare -rx x=\"new\"\ndeclare -r y=\"value\"\n",
    "stderr": "declare: `bad-name': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "declare -r x=old; x=new declare -r x; printf \"status:%s\\n\" \"$?\"; declare -p x",
    "stdout": "status:0\ndeclare -r x=\"old\"\n",
    "stderr": "x: readonly variable\n",
    "status": 0
  },
  {
    "source": "x=old; f() { local x=local; x=new declare -r x; declare -p x; }; f; declare -p x",
    "stdout": "declare -rx x=\"new\"\ndeclare -- x=\"old\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; f() { x=new declare -r x; declare -p x; }; f; declare -p x",
    "stdout": "declare -rx x=\"new\"\ndeclare -- x=\"old\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; (x=3+4 declare -r x; declare -p x); declare -p x",
    "stdout": "declare -irx x=\"7\"\ndeclare -i x=\"2\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; value=$(x=3+4 declare -r x; declare -p x); printf \"%s\\n\" \"$value\"; declare -p x",
    "stdout": "declare -irx x=\"7\"\ndeclare -i x=\"2\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; { x=3+4 declare -r x; declare -p x; } & wait; declare -p x",
    "stdout": "declare -irx x=\"7\"\ndeclare -i x=\"2\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; x=3+4 declare -r x | :; declare -p x",
    "stdout": "declare -i x=\"2\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; x=new declare -r x x; declare -p x",
    "stdout": "declare -rx x=\"new\"\n",
    "stderr": "x: readonly variable\n",
    "status": 0
  },
  {
    "source": "declare -i x=2; x=3+4 declare -x x+=5; declare -p x",
    "stdout": "declare -ix x=\"48\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; count=0; x=\"count++\" declare -x x; declare -p x count",
    "stdout": "declare -ix x=\"1\"\ndeclare -- count=\"2\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; count=0; x=3+4 declare -x x=\"count++\"; declare -p x count",
    "stdout": "declare -ix x=\"1\"\ndeclare -- count=\"2\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -a x=(one two); x=three declare -x -a x; declare -p x",
    "stdout": "declare -ax x=([0]=\"three\" [1]=\"two\")\n",
    "stderr": "",
    "status": 0,
    "nativeFailure": true
  },
  {
    "source": "declare -a x=(one two); x=three declare -x -a x=four; declare -p x",
    "stdout": "declare -ax x=([0]=\"four\" [1]=\"two\")\n",
    "stderr": "",
    "status": 0,
    "nativeFailure": true
  },
  {
    "source": "declare -A x=([0]=one [key]=two); x=three declare -x -A x; declare -p x",
    "stdout": "declare -Ax x=([0]=\"three\" [key]=\"two\" )\n",
    "stderr": "",
    "status": 0,
    "nativeFailure": true
  },
  {
    "source": "declare -A x=([0]=one [key]=two); x=three declare -x -A x=four; declare -p x",
    "stdout": "declare -Ax x=([0]=\"four\" [key]=\"two\" )\n",
    "stderr": "",
    "status": 0,
    "nativeFailure": true
  },
  {
    "source": "x=old; x=new declare -x x bad-name y=value; printf \"status:%s\\n\" \"$?\"; declare -p x y",
    "stdout": "status:1\ndeclare -x x=\"new\"\ndeclare -x y=\"value\"\n",
    "stderr": "declare: `bad-name': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "declare -r x=old; x=new declare -x x; printf \"status:%s\\n\" \"$?\"; declare -p x",
    "stdout": "status:0\ndeclare -rx x=\"old\"\n",
    "stderr": "x: readonly variable\n",
    "status": 0
  },
  {
    "source": "x=old; f() { local x=local; x=new declare -x x; declare -p x; }; f; declare -p x",
    "stdout": "declare -x x=\"new\"\ndeclare -- x=\"old\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; f() { x=new declare -x x; declare -p x; }; f; declare -p x",
    "stdout": "declare -x x=\"new\"\ndeclare -- x=\"old\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; (x=3+4 declare -x x; declare -p x); declare -p x",
    "stdout": "declare -ix x=\"7\"\ndeclare -i x=\"2\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; value=$(x=3+4 declare -x x; declare -p x); printf \"%s\\n\" \"$value\"; declare -p x",
    "stdout": "declare -ix x=\"7\"\ndeclare -i x=\"2\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; { x=3+4 declare -x x; declare -p x; } & wait; declare -p x",
    "stdout": "declare -ix x=\"7\"\ndeclare -i x=\"2\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=2; x=3+4 declare -x x | :; declare -p x",
    "stdout": "declare -i x=\"2\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; x=new declare -x x x; declare -p x",
    "stdout": "declare -x x=\"new\"\n",
    "stderr": "",
    "status": 0
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`readonly prefix ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, env: { LC_ALL: 'C' }, limits: { maxPipelineBytes: 2 } });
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

