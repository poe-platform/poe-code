import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash behavior; omit Bash internal trap-table warnings and normalize
// signal termination to the shell exit status (128 + signal number).
const cases = [
  {
    "name": "reset",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'printf first\\\\n; trap - USR2; printf last\\\\n' USR1; trap 'printf second\\\\n' USR2; : \"$(kill -USR1 $$; kill -USR2 $$)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 140,
    "stdout": "first\nlast\n",
    "stderr": ""
  },
  {
    "name": "ignore",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'printf first\\\\n; trap \"\" USR2; printf last\\\\n' USR1; trap 'printf second\\\\n' USR2; : \"$(kill -USR1 $$; kill -USR2 $$)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "first\nlast\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "replace",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'printf first\\\\n; trap \"printf new\\\\n\" USR2; printf last\\\\n' USR1; trap 'printf second\\\\n' USR2; : \"$(kill -USR1 $$; kill -USR2 $$)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "first\nlast\nnewnfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "reset and signal",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'printf first\\\\n; trap - USR2; kill -USR2 $$; printf last\\\\n' USR1; trap 'printf second\\\\n' USR2; : \"$(kill -USR1 $$; kill -USR2 $$)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 140,
    "stdout": "first\n",
    "stderr": ""
  },
  {
    "name": "ignore and signal",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'printf first\\\\n; trap \"\" USR2; kill -USR2 $$; printf last\\\\n' USR1; trap 'printf second\\\\n' USR2; : \"$(kill -USR1 $$; kill -USR2 $$)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "first\nlast\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "replace and signal",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'printf first\\\\n; trap \"printf new\\\\n\" USR2; kill -USR2 $$; printf last\\\\n' USR1; trap 'printf second\\\\n' USR2; : \"$(kill -USR1 $$; kill -USR2 $$)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "first\nnewnlast\nfinal:0:1:old\n",
    "stderr": ""
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`pending signal trap mutation: ${fixture.name}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(fixture.source, { fs, commands, env: { LC_ALL: 'C' } });
  try {
    if (!restore) await execution.run();
    else for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
  } finally { await fs.destroy(); }
});


