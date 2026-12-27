import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded native Bash outcomes.
const fixtures = [
  {
    "source": "set -e; value=$(false; printf survived); printf \"<%s>\\n\" \"$value\"",
    "stdout": "<survived>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -e; shopt -s inherit_errexit; value=$(false; printf survived); printf \"<%s>\\n\" \"$value\"",
    "stdout": "",
    "stderr": "",
    "status": 1
  },
  {
    "source": "set -e; shopt -s inherit_errexit; value=$(false; printf survived) || printf failed; printf \"<%s>\\n\" \"$value\"",
    "stdout": "<survived>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -e; shopt -s inherit_errexit; printf \"<%s>\\n\" \"$(false; printf survived)\"; printf done",
    "stdout": "<>\ndone",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s inherit_errexit; value=$(false; printf survived); printf \"<%s>\\n\" \"$value\"",
    "stdout": "<survived>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -e; shopt -s inherit_errexit; value=$(set +e; false; printf survived); printf \"<%s>\\n\" \"$value\"",
    "stdout": "<survived>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -e; shopt -s inherit_errexit; value=$(shopt -u inherit_errexit; false; printf survived); printf \"<%s>\\n\" \"$value\"",
    "stdout": "",
    "stderr": "",
    "status": 1
  },
  {
    "source": "set -e; shopt -s inherit_errexit; value=$(shopt -po errexit); printf \"<%s>\\n\" \"$value\"",
    "stdout": "<set -o errexit>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -e; shopt -u inherit_errexit; value=$(shopt -po errexit); printf \"<%s>\\n\" \"$value\"",
    "stdout": "",
    "stderr": "",
    "status": 1
  },
  {
    "source": "set -e; shopt -s inherit_errexit; f(){ local -; set +e; }; f; value=$(false; printf survived); printf done",
    "stdout": "",
    "stderr": "",
    "status": 1
  },
  {
    "source": "set -e; shopt -s inherit_errexit; f(){ false; printf survived; }; value=$(f); printf done",
    "stdout": "",
    "stderr": "",
    "status": 1
  },
  {
    "source": "set -e; shopt -s inherit_errexit; f(){ false; printf survived; }; if value=$(f); then printf \"<%s>\\n\" \"$value\"; fi",
    "stdout": "<survived>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -e; shopt -s inherit_errexit; value=$(inner=$(false; printf inner); printf outer); printf done",
    "stdout": "",
    "stderr": "",
    "status": 1
  },
  {
    "source": "set -e; shopt -s inherit_errexit; value=$(false | :; printf survived); printf \"<%s>\\n\" \"$value\"",
    "stdout": "<survived>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -eo pipefail; shopt -s inherit_errexit; value=$(false | :; printf survived); printf \"<%s>\\n\" \"$value\"",
    "stdout": "",
    "stderr": "",
    "status": 1
  },
  {
    "source": "shopt -s inherit_errexit; (shopt -u inherit_errexit); shopt -p inherit_errexit",
    "stdout": "shopt -s inherit_errexit\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u inherit_errexit; f(){ local -; shopt -s inherit_errexit; }; f; shopt -p inherit_errexit",
    "stdout": "shopt -u inherit_errexit\n",
    "stderr": "",
    "status": 1
  },
  {
    "source": "shopt -s inherit_errexit; f(){ local -; :; }; f; shopt -p inherit_errexit",
    "stdout": "shopt -s inherit_errexit\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s inherit_errexit; f(){ local -; shopt -u inherit_errexit; }; f; shopt -p inherit_errexit",
    "stdout": "shopt -s inherit_errexit\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s inherit_errexit; f(){ local -; set -f; }; f; shopt -p inherit_errexit",
    "stdout": "shopt -s inherit_errexit\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s inherit_errexit; f(){ local -; return 7; }; f; shopt -p inherit_errexit",
    "stdout": "shopt -s inherit_errexit\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u inherit_errexit; f(){ local -; shopt -s inherit_errexit; exit 7; }; trap \"shopt -p inherit_errexit\" EXIT; f",
    "stdout": "shopt -s inherit_errexit\n",
    "stderr": "",
    "status": 7
  }
];

for (const fixture of fixtures) test('command substitution inherits errexit only when selected: ' + fixture.source, async () => {
  for (const restore of [false, true]) {
    const fs = createMemoryFuseFileSystem();
    const commands = new CommandRegistry([
      { name: 'false', execute: () => ({ exitCode: 1 }) },
      { name: 'printf', execute: async context => {
        const format = context.args[0]!; assert.ok(['<%s>\\n', 'survived', 'done', 'failed', 'inner', 'outer'].includes(format));
        const output = format === '<%s>\\n' ? context.args.slice(1).map(value => '<' + value + '>\n').join('') : format;
        await context.stdout.write(new TextEncoder().encode(output)); return { exitCode: 0 };
      } },
    ]);
    let execution = new DurableExecution(fixture.source, { fs, commands, limits: { maxPipelineBytes: 2 } });
    try {
      for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
      assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    } finally { await fs.destroy(); }
  }
});
