import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, symlinkFusePath } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results with an equivalent symbolic-link tree.
const fixtures = [
  {
    "source": "set -P; cd \"$ROOT/link\"; record \"$PWD\" \"$OLDPWD\"; cd ..; record \"$PWD\" \"$OLDPWD\"",
    "stdout": "</real/leaf></real/leaf></>\n</real></real></real/leaf>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -o physical; cd -L \"$ROOT/link\"; record \"$PWD\"; cd ..; record \"$PWD\"",
    "stdout": "</link></link>\n</real></real>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -P; cd \"$ROOT/link\"; set +P; cd \"$ROOT/link\"; record \"$PWD\"; cd ..; record \"$PWD\"",
    "stdout": "</link></link>\n</></>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -so physical; cd \"$ROOT/link/..\"; record \"$PWD\"; shopt -uo physical; cd \"$ROOT/link/..\"; record \"$PWD\"",
    "stdout": "</real></real>\n</></>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -P; cd -PL \"$ROOT/link/..\"; record \"$PWD\"; cd -LP \"$ROOT/link/..\"; record \"$PWD\"",
    "stdout": "</></>\n</real></real>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -P; cd \"$ROOT/link\"; pushd \"$ROOT/alias\"; record \"$PWD\"; popd; record \"$PWD\"",
    "stdout": "/other /real/leaf\n</other></other>\n/real/leaf\n</real/leaf></real/leaf>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -P; (set +P; cd \"$ROOT/link\"; record \"$PWD\"); cd \"$ROOT/link\"; record \"$PWD\"",
    "stdout": "</link></link>\n</real/leaf></real/leaf>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set +P; value=$(set -P; cd \"$ROOT/link\"; printf \"%s\" \"$PWD\"); record \"$value\"; cd \"$ROOT/link\"; record \"$PWD\"",
    "stdout": "</></real/leaf>\n</link></link>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -P; cd -L \"$ROOT/link\"; cd .; record \"$PWD\" \"$OLDPWD\"",
    "stdout": "</real/leaf></real/leaf></link>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "CDPATH=\"$ROOT/\"; set -P; cd link; record \"$PWD\" \"$OLDPWD\"",
    "stdout": "/link\n</real/leaf></real/leaf></>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "HOME=\"$ROOT/link\"; set -P; cd; record \"$PWD\" \"$OLDPWD\"",
    "stdout": "</real/leaf></real/leaf></>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -P; cd \"$ROOT/link\"; cd -L \"$ROOT/alias\"; cd -; record \"$PWD\" \"$OLDPWD\"",
    "stdout": "/real/leaf\n</real/leaf></real/leaf></alias>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -P; cd -L \"$ROOT/link\"; cd -L \"$ROOT/alias\"; cd -; record \"$PWD\" \"$OLDPWD\"",
    "stdout": "/link\n</real/leaf></real/leaf></alias>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "CDPATH=\"$ROOT/\"; cd -P link; record \"$PWD\"",
    "stdout": "/link\n</real/leaf></real/leaf>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "CDPATH=\"$ROOT/./\"; set -P; cd link; record \"$PWD\"",
    "stdout": "/./link\n</real/leaf></real/leaf>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -P; cd -L \"$ROOT/link\"; cd -L \"$ROOT/alias\"; cd -L -; record \"$PWD\"",
    "stdout": "/link\n</link></link>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "CDPATH=.; set -P; cd link; record \"$PWD\"",
    "stdout": "./link\n</real/leaf></real/leaf>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "OLDPWD=./link; set -P; cd -; record \"$PWD\"",
    "stdout": "./link\n</real/leaf></real/leaf>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "CDPATH=\"$ROOT///\"; set -P; cd link; record \"$PWD\"",
    "stdout": "///link\n</real/leaf></real/leaf>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -P; f(){ set +P; }; f; cd \"$ROOT/link\"; record \"$PWD\"",
    "stdout": "</link></link>\n",
    "stderr": "",
    "status": 0
  }
];

for (const fixture of fixtures) test('physical directory option survives every checkpoint: ' + fixture.source, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/real/leaf', { recursive: true });
  await mkdirFusePath(fs, '/other');
  await symlinkFusePath(fs, '/real/leaf', '/link');
  await symlinkFusePath(fs, '/other', '/alias');
  const commands = new CommandRegistry([
    { name: 'record', execute: async context => {
      await context.stdout.write(new TextEncoder().encode([context.cwd, ...context.args].map(arg => '<' + arg + '>').join('') + '\n'));
      return { exitCode: 0 };
    } },
    { name: 'printf', execute: async context => {
      assert.equal(context.args[0], '%s'); await context.stdout.write(new TextEncoder().encode(context.args[1])); return { exitCode: 0 };
    } },
  ]);
  let execution = new DurableExecution(fixture.source, { fs, commands, env: { ROOT: '', PWD: '/' } });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
  } finally { await fs.destroy(); }
});
