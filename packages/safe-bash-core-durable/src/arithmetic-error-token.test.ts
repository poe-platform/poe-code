import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 diagnostics, with the executable/line prefix removed.
const cases = [
  {
    "source": "declare -i x; x='1/0'",
    "stderr": "1/0: division by 0 (error token is \"0\")\n",
    "status": 1
  },
  {
    "source": "declare -i x; x='1 / (2-2)'",
    "stderr": "1 / (2-2): division by 0 (error token is \"(2-2)\")\n",
    "status": 1
  },
  {
    "source": "declare -i x; x='1 / zero + 2'",
    "stderr": "1 / zero + 2: division by 0 (error token is \"zero + 2\")\n",
    "status": 1
  },
  {
    "source": "declare -i x; x='1 / (zero) + 2'",
    "stderr": "1 / (zero) + 2: division by 0 (error token is \"(zero) + 2\")\n",
    "status": 1
  },
  {
    "source": "declare -i x; x='1/0 + 4'",
    "stderr": "1/0 + 4: division by 0 (error token is \"0 + 4\")\n",
    "status": 1
  },
  {
    "source": "declare -i x; x='a=3,a/=0'",
    "stderr": "a=3,a/=0: division by 0 (error token is \"0\")\n",
    "status": 1
  },
  {
    "source": "declare -i x; x='a=3,a%=(2-2)'",
    "stderr": "a=3,a%=(2-2): division by 0 (error token is \")\")\n",
    "status": 1
  },
  {
    "source": "declare -i x; x='2**-1'",
    "stderr": "2**-1: exponent less than 0 (error token is \"1\")\n",
    "status": 1
  },
  {
    "source": "declare -i x; x='1/(1/0)'",
    "stderr": "1/(1/0): division by 0 (error token is \"0)\")\n",
    "status": 1
  },
  {
    "source": "declare -i x; x='1/(x=0)'",
    "stderr": "1/(x=0): division by 0 (error token is \"(x=0)\")\n",
    "status": 1
  },
  {
    "source": "declare -i x; x='1 / 0   '",
    "stderr": "1 / 0   : division by 0 (error token is \"0   \")\n",
    "status": 1
  },
  {
    "source": "declare -i x; x='1 / ( 0 )   '",
    "stderr": "1 / ( 0 )   : division by 0 (error token is \"( 0 )   \")\n",
    "status": 1
  },
  {
    "source": "declare -i x; x='5 % 0*4'",
    "stderr": "5 % 0*4: division by 0 (error token is \"0*4\")\n",
    "status": 1
  },
  {
    "source": "declare -i x; x='1/ +0'",
    "stderr": "1/ +0: division by 0 (error token is \"+0\")\n",
    "status": 1
  },
  {
    "source": "declare -i x; x='a=1,a/=1-1+0'",
    "stderr": "a=1,a/=1-1+0: division by 0 (error token is \"0\")\n",
    "status": 1
  },
  {
    "source": "declare -i x; x='2**(1-2)'",
    "stderr": "2**(1-2): exponent less than 0 (error token is \")\")\n",
    "status": 1
  },
  {
    "source": "declare -i x; x='2**-zero-1'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x; x='1/(a=0,b=0)'",
    "stderr": "1/(a=0,b=0): division by 0 (error token is \"(a=0,b=0)\")\n",
    "status": 1
  }
];
for (const entry of cases) test('arithmetic runtime errors retain the original error token: ' + entry.source, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(entry.source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(entry.source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, entry.status);
    assert.equal(new TextDecoder().decode(execution.result.stderr), entry.stderr);
  } finally { await fs.destroy(); }
});
