import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results, including literal source and newly inserted alias text.
const cases = [
  {
    "source": "shopt -s expand_aliases; alias x=\"printf '%s' \\$'\\\\u0080'\"\nf(){ printf %s \"$(x)\"; }\nLC_ALL=C\nf",
    "locale": "C.UTF-8",
    "status": 0,
    "stdout": [
      92,
      117,
      48,
      48,
      56,
      48
    ],
    "stderr": []
  },
  {
    "source": "shopt -s expand_aliases; alias x=\"printf '%s' \\$'\\\\u0080'\"\nf(){ printf %s \"$(printf %s $'\\u0080'; x)\"; }\nLC_ALL=C\nf",
    "locale": "C.UTF-8",
    "status": 0,
    "stdout": [
      194,
      128,
      92,
      117,
      48,
      48,
      56,
      48
    ],
    "stderr": []
  },
  {
    "source": "shopt -s expand_aliases; alias x=\"printf '%s' \\$'\\\\u0080'\"\nf(){ read -r value < <(x); printf %s \"$value\"; }\nLC_ALL=C\nf",
    "locale": "C.UTF-8",
    "status": 0,
    "stdout": [
      92,
      117,
      48,
      48,
      56,
      48
    ],
    "stderr": []
  },
  {
    "source": "shopt -s expand_aliases; alias x=\"printf '%s' \\$'\\\\u0080'\"\nf(){ read -r value < <(printf %s $'\\u0080'; x); printf %s \"$value\"; }\nLC_ALL=C\nf",
    "locale": "C.UTF-8",
    "status": 0,
    "stdout": [
      194,
      128,
      92,
      117,
      48,
      48,
      56,
      48
    ],
    "stderr": []
  },
  {
    "source": "shopt -s expand_aliases; alias x=\"printf '%s' \\$'\\\\u0080'\"\nf(){ printf %s \"$(x)\"; }\nLC_ALL=C.UTF-8\nf",
    "locale": "C",
    "status": 0,
    "stdout": [
      194,
      128
    ],
    "stderr": []
  },
  {
    "source": "shopt -s expand_aliases; alias x=\"printf '%s' \\$'\\\\u0080'\"\nf(){ printf %s \"$(printf %s $'\\u0080'; x)\"; }\nLC_ALL=C.UTF-8\nf",
    "locale": "C",
    "status": 0,
    "stdout": [
      92,
      117,
      48,
      48,
      56,
      48,
      194,
      128
    ],
    "stderr": []
  },
  {
    "source": "shopt -s expand_aliases; alias x=\"printf '%s' \\$'\\\\u0080'\"\nf(){ read -r value < <(x); printf %s \"$value\"; }\nLC_ALL=C.UTF-8\nf",
    "locale": "C",
    "status": 0,
    "stdout": [
      194,
      128
    ],
    "stderr": []
  },
  {
    "source": "shopt -s expand_aliases; alias x=\"printf '%s' \\$'\\\\u0080'\"\nf(){ read -r value < <(printf %s $'\\u0080'; x); printf %s \"$value\"; }\nLC_ALL=C.UTF-8\nf",
    "locale": "C",
    "status": 0,
    "stdout": [
      92,
      117,
      48,
      48,
      56,
      48,
      194,
      128
    ],
    "stderr": []
  },
  {
    "source": "shopt -s expand_aliases; alias 'x=printf %s $'\"'\"'\\u0080'\"'\"''\nf(){ printf %s \"$(x)\"; }\nLC_ALL=C f; LC_ALL=C.UTF-8 f",
    "locale": "C.UTF-8",
    "status": 0,
    "stdout": [
      92,
      117,
      48,
      48,
      56,
      48,
      194,
      128
    ],
    "stderr": []
  },
  {
    "source": "shopt -s expand_aliases; alias 'x=printf %s \"$(printf %s $'\"'\"'\\u0080'\"'\"')\"'\nf(){ printf %s \"$(x)\"; }\nLC_ALL=C f; LC_ALL=C.UTF-8 f",
    "locale": "C.UTF-8",
    "status": 0,
    "stdout": [
      92,
      117,
      48,
      48,
      56,
      48,
      194,
      128
    ],
    "stderr": []
  },
  {
    "source": "shopt -s expand_aliases; alias 'x=read -r inner < <(printf %s $'\"'\"'\\u0080'\"'\"'); printf %s \"$inner\"'\nf(){ printf %s \"$(x)\"; }\nLC_ALL=C f; LC_ALL=C.UTF-8 f",
    "locale": "C.UTF-8",
    "status": 0,
    "stdout": [
      92,
      117,
      48,
      48,
      56,
      48,
      194,
      128
    ],
    "stderr": []
  }
];
for (const entry of cases) for (const restore of [false, true]) test(`alias parsing locale ${entry.locale}, restore=${restore}: ${entry.source}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(entry.source, { fs, commands, env: { LC_ALL: entry.locale } });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(entry.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, entry.status);
    assert.deepEqual([...execution.result.stdout], entry.stdout); assert.deepEqual([...execution.result.stderr], entry.stderr);
  } finally { await fs.destroy(); }
});

test('restore rejects missing or malformed alias locale settings', async () => {
  const entry = cases[0]!, fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const execution = new DurableExecution(entry.source, { fs, commands, env: { LC_ALL: entry.locale } });
  try {
    for (let step = 0; step < 150; step++) {
      const event = await execution.step();
      const state = JSON.parse(execution.snapshot());
      if (event.kind !== 'before-dispatch' || state.sources.at(-1)?.backtick === undefined) continue;
      for (const value of [undefined, null, 0, 'C']) {
        const changed = JSON.parse(execution.snapshot()); changed.sources.at(-1).aliasLocale = value;
        assert.throws(() => DurableExecution.restore(entry.source, JSON.stringify(changed), { fs, commands }), /snapshot/i);
      }
      return;
    }
    assert.fail('missing deferred alias dispatch');
  } finally { await fs.destroy(); }
});
