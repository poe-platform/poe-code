import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

const cases = [
  {
    "source": "getopts $':\\377' o $'-\\377'; printf '%s:%s:%s:%s' \"$?\" \"$o\" \"${OPTARG-unset}\" \"$OPTIND\"",
    "output": [
      49,
      58,
      63,
      58,
      117,
      110,
      115,
      101,
      116,
      58,
      50
    ],
    "error": [],
    "status": 0
  },
  {
    "source": "getopts $':\\377:' o $'-\\377'; printf '%s:%s:%s:%s' \"$?\" \"$o\" \"${OPTARG-unset}\" \"$OPTIND\"",
    "output": [
      48,
      58,
      58,
      58,
      255,
      58,
      50
    ],
    "error": [],
    "status": 0
  },
  {
    "source": "getopts ':a' o $'-\\376'; printf '%s:%s:%s:%s' \"$?\" \"$o\" \"${OPTARG-unset}\" \"$OPTIND\"",
    "output": [
      48,
      58,
      63,
      58,
      254,
      58,
      50
    ],
    "error": [],
    "status": 0
  },
  {
    "source": "getopts a o $'-\\376'; printf '%s:%s:%s:%s' \"$?\" \"$o\" \"${OPTARG-unset}\" \"$OPTIND\"",
    "output": [
      48,
      58,
      63,
      58,
      117,
      110,
      115,
      101,
      116,
      58,
      50
    ],
    "error": [
      100,
      117,
      114,
      97,
      98,
      108,
      101,
      58,
      32,
      105,
      108,
      108,
      101,
      103,
      97,
      108,
      32,
      111,
      112,
      116,
      105,
      111,
      110,
      32,
      45,
      45,
      32,
      254,
      10
    ],
    "status": 0
  },
  {
    "source": "getopts a: o $'-a\\376tail'; printf '%s:%s:%s:%s' \"$?\" \"$o\" \"${OPTARG-unset}\" \"$OPTIND\"",
    "output": [
      48,
      58,
      97,
      58,
      254,
      116,
      97,
      105,
      108,
      58,
      50
    ],
    "error": [],
    "status": 0
  },
  {
    "source": "getopts a: o -a $'\\376tail'; printf '%s:%s:%s:%s' \"$?\" \"$o\" \"${OPTARG-unset}\" \"$OPTIND\"",
    "output": [
      48,
      58,
      97,
      58,
      254,
      116,
      97,
      105,
      108,
      58,
      51
    ],
    "error": [],
    "status": 0
  },
  {
    "source": "getopts '\u00e9' o -\u00e9; printf '%s:' \"$o\"; getopts '\u00e9' o -\u00e9; printf '%s:%s' \"$o\" \"$OPTIND\"",
    "output": [
      195,
      58,
      169,
      58,
      50
    ],
    "error": [],
    "status": 0
  },
  {
    "source": "getopts a $'bad\\377' -a; printf '%s:%s' \"$?\" \"$OPTIND\"",
    "output": [
      49,
      58,
      50
    ],
    "error": [
      100,
      117,
      114,
      97,
      98,
      108,
      101,
      58,
      32,
      108,
      105,
      110,
      101,
      32,
      49,
      58,
      32,
      103,
      101,
      116,
      111,
      112,
      116,
      115,
      58,
      32,
      96,
      98,
      97,
      100,
      255,
      39,
      58,
      32,
      110,
      111,
      116,
      32,
      97,
      32,
      118,
      97,
      108,
      105,
      100,
      32,
      105,
      100,
      101,
      110,
      116,
      105,
      102,
      105,
      101,
      114,
      10
    ],
    "status": 0
  }
];
for (const entry of cases) test('getopts preserves raw option and argument bytes: ' + entry.source, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(entry.source, { fs, commands, argv0: 'durable' });
  try {
    for (let count = 0; count < 220 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(entry.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, entry.status);
    assert.deepEqual([...execution.result.stdout], entry.output);
    if (entry.source.includes('bad')) assert.ok(new TextDecoder().decode(execution.result.stderr).includes('not a valid identifier'));
    else assert.deepEqual([...execution.result.stderr], entry.error);
  } finally { await fs.destroy(); }
});
