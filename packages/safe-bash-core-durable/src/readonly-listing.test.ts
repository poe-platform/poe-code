import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 results. Native reference commands are not run in tests.
const cases = [
  {
    "source": "zz_scalar=one; readonly zz_readonly=two; export zz_exported=three; declare -i zz_integer=4; declare -a zz_indexed=(five); declare -A zz_assoc=([key]=six); declare -irx zz_all=7; declare -ar zz_ra=(eight); declare -Ax zz_xa=([key]=nine); declare -ai zz_ia=(10); declare -rx",
    "output": "declare -irx zz_all=\"7\"\ndeclare -x zz_exported=\"three\"\ndeclare -ar zz_ra=([0]=\"eight\")\ndeclare -r zz_readonly=\"two\"\ndeclare -Ax zz_xa=([key]=\"nine\" )\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "zz_scalar=one; readonly zz_readonly=two; export zz_exported=three; declare -i zz_integer=4; declare -a zz_indexed=(five); declare -A zz_assoc=([key]=six); declare -irx zz_all=7; declare -ar zz_ra=(eight); declare -Ax zz_xa=([key]=nine); declare -ai zz_ia=(10); declare -ir",
    "output": "declare -irx zz_all=\"7\"\ndeclare -ai zz_ia=([0]=\"10\")\ndeclare -i zz_integer=\"4\"\ndeclare -ar zz_ra=([0]=\"eight\")\ndeclare -r zz_readonly=\"two\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "zz_scalar=one; readonly zz_readonly=two; export zz_exported=three; declare -i zz_integer=4; declare -a zz_indexed=(five); declare -A zz_assoc=([key]=six); declare -irx zz_all=7; declare -ar zz_ra=(eight); declare -Ax zz_xa=([key]=nine); declare -ai zz_ia=(10); declare -ix",
    "output": "declare -irx zz_all=\"7\"\ndeclare -x zz_exported=\"three\"\ndeclare -ai zz_ia=([0]=\"10\")\ndeclare -i zz_integer=\"4\"\ndeclare -Ax zz_xa=([key]=\"nine\" )\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "zz_scalar=one; readonly zz_readonly=two; export zz_exported=three; declare -i zz_integer=4; declare -a zz_indexed=(five); declare -A zz_assoc=([key]=six); declare -irx zz_all=7; declare -ar zz_ra=(eight); declare -Ax zz_xa=([key]=nine); declare -ai zz_ia=(10); declare -irx",
    "output": "declare -irx zz_all=\"7\"\ndeclare -x zz_exported=\"three\"\ndeclare -ai zz_ia=([0]=\"10\")\ndeclare -i zz_integer=\"4\"\ndeclare -ar zz_ra=([0]=\"eight\")\ndeclare -r zz_readonly=\"two\"\ndeclare -Ax zz_xa=([key]=\"nine\" )\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "zz_scalar=one; readonly zz_readonly=two; export zz_exported=three; declare -i zz_integer=4; declare -a zz_indexed=(five); declare -A zz_assoc=([key]=six); declare -irx zz_all=7; declare -ar zz_ra=(eight); declare -Ax zz_xa=([key]=nine); declare -ai zz_ia=(10); declare -ar",
    "output": "declare -ar zz_ra=([0]=\"eight\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "zz_scalar=one; readonly zz_readonly=two; export zz_exported=three; declare -i zz_integer=4; declare -a zz_indexed=(five); declare -A zz_assoc=([key]=six); declare -irx zz_all=7; declare -ar zz_ra=(eight); declare -Ax zz_xa=([key]=nine); declare -ai zz_ia=(10); declare -Ar",
    "output": "",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "zz_scalar=one; readonly zz_readonly=two; export zz_exported=three; declare -i zz_integer=4; declare -a zz_indexed=(five); declare -A zz_assoc=([key]=six); declare -irx zz_all=7; declare -ar zz_ra=(eight); declare -Ax zz_xa=([key]=nine); declare -ai zz_ia=(10); declare -arx",
    "output": "declare -ar zz_ra=([0]=\"eight\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "zz_scalar=one; readonly zz_readonly=two; export zz_exported=three; declare -i zz_integer=4; declare -a zz_indexed=(five); declare -A zz_assoc=([key]=six); declare -irx zz_all=7; declare -ar zz_ra=(eight); declare -Ax zz_xa=([key]=nine); declare -ai zz_ia=(10); declare -Aix",
    "output": "declare -Ax zz_xa=([key]=\"nine\" )\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "zz_scalar=one; readonly zz_readonly=two; export zz_exported=three; declare -i zz_integer=4; declare -a zz_indexed=(five); declare -A zz_assoc=([key]=six); declare -irx zz_all=7; declare -ar zz_ra=(eight); declare -Ax zz_xa=([key]=nine); declare -ai zz_ia=(10); declare -aA",
    "output": "",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "zz_scalar=one; readonly zz_readonly=two; export zz_exported=three; declare -i zz_integer=4; declare -a zz_indexed=(five); declare -A zz_assoc=([key]=six); declare -irx zz_all=7; declare -ar zz_ra=(eight); declare -Ax zz_xa=([key]=nine); declare -ai zz_ia=(10); declare -Aa",
    "output": "",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "zz_scalar=one; readonly zz_readonly=two; export zz_exported=three; declare -i zz_integer=4; declare -a zz_indexed=(five); declare -A zz_assoc=([key]=six); declare -irx zz_all=7; declare -ar zz_ra=(eight); declare -Ax zz_xa=([key]=nine); declare -ai zz_ia=(10); declare -aix",
    "output": "declare -ai zz_ia=([0]=\"10\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "zz_scalar=one; readonly zz_readonly=two; export zz_exported=three; declare -i zz_integer=4; declare -a zz_indexed=(five); declare -A zz_assoc=([key]=six); declare -irx zz_all=7; declare -ar zz_ra=(eight); declare -Ax zz_xa=([key]=nine); declare -ai zz_ia=(10); declare +r",
    "output": "zz_all=7\nzz_assoc=([key]=\"six\" )\nzz_exported=three\nzz_ia=([0]=\"10\")\nzz_indexed=([0]=\"five\")\nzz_integer=4\nzz_ra=([0]=\"eight\")\nzz_readonly=two\nzz_scalar=one\nzz_xa=([key]=\"nine\" )\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "zz_scalar=one; readonly zz_readonly=two; export zz_exported=three; declare -i zz_integer=4; declare -a zz_indexed=(five); declare -A zz_assoc=([key]=six); declare -irx zz_all=7; declare -ar zz_ra=(eight); declare -Ax zz_xa=([key]=nine); declare -ai zz_ia=(10); declare +r -x",
    "output": "declare -irx zz_all=\"7\"\ndeclare -x zz_exported=\"three\"\ndeclare -Ax zz_xa=([key]=\"nine\" )\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "zz_scalar=one; readonly zz_readonly=two; export zz_exported=three; declare -i zz_integer=4; declare -a zz_indexed=(five); declare -A zz_assoc=([key]=six); declare -irx zz_all=7; declare -ar zz_ra=(eight); declare -Ax zz_xa=([key]=nine); declare -ai zz_ia=(10); readonly -a",
    "output": "declare -ar zz_ra=([0]=\"eight\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "zz_scalar=one; readonly zz_readonly=two; export zz_exported=three; declare -i zz_integer=4; declare -a zz_indexed=(five); declare -A zz_assoc=([key]=six); declare -irx zz_all=7; declare -ar zz_ra=(eight); declare -Ax zz_xa=([key]=nine); declare -ai zz_ia=(10); readonly -A",
    "output": "",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "zz_scalar=one; readonly zz_readonly=two; export zz_exported=three; declare -i zz_integer=4; declare -a zz_indexed=(five); declare -A zz_assoc=([key]=six); declare -irx zz_all=7; declare -ar zz_ra=(eight); declare -Ax zz_xa=([key]=nine); declare -ai zz_ia=(10); readonly -aA",
    "output": "",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "zz_scalar=one; readonly zz_readonly=two; export zz_exported=three; declare -i zz_integer=4; declare -a zz_indexed=(five); declare -A zz_assoc=([key]=six); declare -irx zz_all=7; declare -ar zz_ra=(eight); declare -Ax zz_xa=([key]=nine); declare -ai zz_ia=(10); readonly -n",
    "output": "declare -irx zz_all=\"7\"\ndeclare -ar zz_ra=([0]=\"eight\")\ndeclare -r zz_readonly=\"two\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "zz_scalar=one; readonly zz_readonly=two; export zz_exported=three; declare -i zz_integer=4; declare -a zz_indexed=(five); declare -A zz_assoc=([key]=six); declare -irx zz_all=7; declare -ar zz_ra=(eight); declare -Ax zz_xa=([key]=nine); declare -ai zz_ia=(10); declare -rxp zz_scalar",
    "output": "declare -- zz_scalar=\"one\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "zz_scalar=one; readonly zz_readonly=two; export zz_exported=three; declare -i zz_integer=4; declare -a zz_indexed=(five); declare -A zz_assoc=([key]=six); declare -irx zz_all=7; declare -ar zz_ra=(eight); declare -Ax zz_xa=([key]=nine); declare -ai zz_ia=(10); declare -ar zz_scalar",
    "output": "",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "zz_scalar=one; readonly zz_readonly=two; export zz_exported=three; declare -i zz_integer=4; declare -a zz_indexed=(five); declare -A zz_assoc=([key]=six); declare -irx zz_all=7; declare -ar zz_ra=(eight); declare -Ax zz_xa=([key]=nine); declare -ai zz_ia=(10); typeset -irx",
    "output": "declare -irx zz_all=\"7\"\ndeclare -x zz_exported=\"three\"\ndeclare -ai zz_ia=([0]=\"10\")\ndeclare -i zz_integer=\"4\"\ndeclare -ar zz_ra=([0]=\"eight\")\ndeclare -r zz_readonly=\"two\"\ndeclare -Ax zz_xa=([key]=\"nine\" )\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "zz_scalar=one; readonly zz_readonly=two; export zz_exported=three; declare -i zz_integer=4; declare -a zz_indexed=(five); declare -A zz_assoc=([key]=six); declare -irx zz_all=7; declare -ar zz_ra=(eight); declare -Ax zz_xa=([key]=nine); declare -ai zz_ia=(10); f(){ local zz_local=plain; local -r zz_ro=protected; local -x zz_ex=exported; local -rx; }; f",
    "output": "declare -x zz_ex=\"exported\"\ndeclare -- zz_local=\"plain\"\ndeclare -r zz_ro=\"protected\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "zz_scalar=one; readonly zz_readonly=two; export zz_exported=three; declare -i zz_integer=4; declare -a zz_indexed=(five); declare -A zz_assoc=([key]=six); declare -irx zz_all=7; declare -ar zz_ra=(eight); declare -Ax zz_xa=([key]=nine); declare -ai zz_ia=(10); f(){ local zz_local=plain; local -r zz_ro=protected; local -x zz_ex=exported; declare -rx; }; f",
    "output": "declare -irx zz_all=\"7\"\ndeclare -x zz_ex=\"exported\"\ndeclare -x zz_exported=\"three\"\ndeclare -ar zz_ra=([0]=\"eight\")\ndeclare -r zz_readonly=\"two\"\ndeclare -r zz_ro=\"protected\"\ndeclare -Ax zz_xa=([key]=\"nine\" )\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -ar zz_indexed=(a); declare -Ar zz_assoc=([key]=b); readonly -aA",
    "output": "",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -ar zz_indexed=(a); declare -Ar zz_assoc=([key]=b); readonly -Aa",
    "output": "",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -ar zz_indexed=(a); declare -Ar zz_assoc=([key]=b); declare -a -A",
    "output": "",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -ar zz_indexed=(a); declare -Ar zz_assoc=([key]=b); declare -A -a",
    "output": "",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -ar zz_indexed=(a); declare -Ar zz_assoc=([key]=b); declare -aAp zz_indexed zz_assoc",
    "output": "declare -ar zz_indexed=([0]=\"a\")\ndeclare -Ar zz_assoc=([key]=\"b\" )\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -ar zz_indexed=(a); declare -Ar zz_assoc=([key]=b); readonly -a -A",
    "output": "",
    "status": 0,
    "stderr": ""
  }
];
for (const entry of cases) test('declaration attribute filters survive restoration: ' + entry.source, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(entry.source, { fs, commands });
  try {
    for (let count = 0; count < 1200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(entry.source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, entry.status);
    const output = new TextDecoder().decode(execution.result.stdout).split('\n').filter(line => line.startsWith('zz_') || line.startsWith('declare ') && line.split(' ', 3)[2]?.startsWith('zz_')).join('\n');
    assert.equal(output ? output + '\n' : '', entry.output);
    assert.equal(new TextDecoder().decode(execution.result.stderr), entry.stderr);
  } finally { await fs.destroy(); }
});
