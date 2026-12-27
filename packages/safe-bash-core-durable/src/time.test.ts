import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, createDeviceFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash stdin results; diagnostic source prefixes are omitted.
const cases = [
  {
    "source": "TIMEFORMAT=elapsed; time :; printf \"status=%s\" \"$?\"",
    "stdout": "status=0",
    "stderr": "elapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; time false; printf \"status=%s\" \"$?\"",
    "stdout": "status=1",
    "stderr": "elapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; time ! false; printf \"status=%s\" \"$?\"",
    "stdout": "status=0",
    "stderr": "elapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; ! time false; printf \"status=%s\" \"$?\"",
    "stdout": "status=0",
    "stderr": "elapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; ! time ! false; printf \"status=%s\" \"$?\"",
    "stdout": "status=1",
    "stderr": "elapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; time { printf body; }; printf \"status=%s\" \"$?\"",
    "stdout": "bodystatus=0",
    "stderr": "elapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; time (printf body); printf \"status=%s\" \"$?\"",
    "stdout": "bodystatus=0",
    "stderr": "elapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; time printf body | { read -r x; printf \"%s\" \"$x\"; }; printf \"status=%s\" \"$?\"",
    "stdout": "bodystatus=0",
    "stderr": "elapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; time : && printf yes; time false || printf no",
    "stdout": "yesno",
    "stderr": "elapsed\nelapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; time -- :; printf \"status=%s\" \"$?\"",
    "stdout": "status=0",
    "stderr": "real 0.00\nuser 0.00\nsys 0.00\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; time; printf \"status=%s\" \"$?\"",
    "stdout": "status=0",
    "stderr": "elapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; time time :; printf \"status=%s\" \"$?\"",
    "stdout": "status=0",
    "stderr": "elapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; time { TIMEFORMAT=changed; :; }; printf after",
    "stdout": "after",
    "stderr": "changed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; f(){ time { return 4; }; printf bad; }; f; printf \"status=%s\" \"$?\"",
    "stdout": "status=4",
    "stderr": "",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; time { exit 4; }; printf bad",
    "stdout": "",
    "stderr": "elapsed\n",
    "status": 4
  },
  {
    "source": "TIMEFORMAT=elapsed; set -e; time false; printf bad",
    "stdout": "",
    "stderr": "elapsed\n",
    "status": 1
  },
  {
    "source": "TIMEFORMAT=elapsed; time : & wait; printf after",
    "stdout": "after",
    "stderr": "elapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; x=$(time printf value); printf \"%s\" \"$x\"",
    "stdout": "value",
    "stderr": "elapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; for x in one two; do time printf \"%s\" \"$x\"; done",
    "stdout": "onetwo",
    "stderr": "elapsed\nelapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; shopt -s expand_aliases\nalias time=\"printf alias\"\ntime :",
    "stdout": "alias",
    "stderr": "",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; false; time; printf \"status=%s\" \"$?\"",
    "stdout": "status=0",
    "stderr": "elapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; false; time printf \"%s\" \"$?\"; printf \"status=%s\" \"$?\"",
    "stdout": "1status=0",
    "stderr": "elapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; time !; printf \"status=%s\" \"$?\"",
    "stdout": "status=1",
    "stderr": "elapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; time exec printf body; printf bad",
    "stdout": "body",
    "stderr": "",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; time { for x in a b; do break; done; printf done; }; printf after",
    "stdout": "doneafter",
    "stderr": "elapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; for x in a b; do time { printf body; break; }; printf bad; done; printf after",
    "stdout": "bodyafter",
    "stderr": "elapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; for x in a b; do time { printf body; continue; }; printf bad; done; printf after",
    "stdout": "bodybodyafter",
    "stderr": "elapsed\nelapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; f(){ time :; }; declare -f f; f",
    "stdout": "f () \n{ \n    time :\n}\n",
    "stderr": "elapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; time time -p :; printf \"status=%s\" \"$?\"",
    "stdout": "status=0",
    "stderr": "real 0.00\nuser 0.00\nsys 0.00\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; time -p time :; printf \"status=%s\" \"$?\"",
    "stdout": "status=0",
    "stderr": "real 0.00\nuser 0.00\nsys 0.00\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; time ! time false; printf \"status=%s\" \"$?\"",
    "stdout": "status=0",
    "stderr": "elapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; TIMEFORMAT=\"\"; time :; printf after",
    "stdout": "after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; value=reference; unset TIMEFORMAT; declare -n TIMEFORMAT=value; time :; printf after",
    "stdout": "after",
    "stderr": "reference\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; time { trap \"printf trap\" EXIT; exit 4; }; printf bad",
    "stdout": "trap",
    "stderr": "elapsed\n",
    "status": 4
  },
  {
    "source": "TIMEFORMAT=elapsed; time (trap \"printf child\" EXIT; :); printf after",
    "stdout": "childafter",
    "stderr": "elapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; time : 2>/dev/null; printf after",
    "stdout": "after",
    "stderr": "elapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; { time :; } 2>/dev/null; printf after",
    "stdout": "after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; time ! false | :; printf \"status=%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"",
    "stdout": "status=1:1 0",
    "stderr": "elapsed\n",
    "status": 0
  },
  {
    "source": "a=(zero one); i=0; declare -n TIMEFORMAT='a[i++]'; time :; printf 'i=%s' \"$i\"",
    "stdout": "i=0",
    "stderr": "\nreal\t0m0.000s\nuser\t0m0.000s\nsys\t0m0.000s\n",
    "status": 0
  },
  {
    "source": "a=(zero one); declare -n TIMEFORMAT='a[$(printf 1)]'; time :",
    "stdout": "",
    "stderr": "\nreal\t0m0.000s\nuser\t0m0.000s\nsys\t0m0.000s\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=''; time :; printf \"status=%s\" \"$?\"",
    "stdout": "status=0",
    "stderr": "",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=text; time :; printf \"status=%s\" \"$?\"",
    "stdout": "status=0",
    "stderr": "text\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=%; time :; printf \"status=%s\" \"$?\"",
    "stdout": "status=0",
    "stderr": "%\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=%%; time :; printf \"status=%s\" \"$?\"",
    "stdout": "status=0",
    "stderr": "%\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=%0R/%0U/%0S; time :; printf \"status=%s\" \"$?\"",
    "stdout": "status=0",
    "stderr": "0/0/0\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=%3P; time :; printf \"status=%s\" \"$?\"",
    "stdout": "status=0",
    "stderr": "TIMEFORMAT: `P': invalid format character\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=%q; time :; printf \"status=%s\" \"$?\"",
    "stdout": "status=0",
    "stderr": "TIMEFORMAT: `q': invalid format character\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=%3; time :; printf \"status=%s\" \"$?\"",
    "stdout": "status=0",
    "stderr": "TIMEFORMAT: `\u0000': invalid format character\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=%l; time :; printf \"status=%s\" \"$?\"",
    "stdout": "status=0",
    "stderr": "TIMEFORMAT: `\u0000': invalid format character\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=%12R; time :; printf \"status=%s\" \"$?\"",
    "stdout": "status=0",
    "stderr": "TIMEFORMAT: `2': invalid format character\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT='trailing\\n'; time :; printf \"status=%s\" \"$?\"",
    "stdout": "status=0",
    "stderr": "trailing\\n\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT='x\ny'; time :; printf \"status=%s\" \"$?\"",
    "stdout": "status=0",
    "stderr": "x\ny\n",
    "status": 0
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`timed command ${index}, restore=${restore}`, async context => {
  context.mock.method(Date, 'now', () => 1000000);
  const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem()), commands = new CommandRegistry([createPrintfCommand(), { name: 'false', execute: () => ({ exitCode: 1 }) }]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands });
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});
