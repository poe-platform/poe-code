import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results. The signal command delivers USR1 through the host.
const cases = [
  {
    "source": "source ./lib\nf\nprintf \"%s\\n\" \"$LINENO\"",
    "files": {
      "lib": "printf \"%s\\n\" \"$LINENO\"\nf(){\n printf \"%s\\n\" \"$LINENO\";\n}\nf\n",
      "nested": "printf \"%s\\n\" \"$LINENO\"\nsource ./lib\nprintf \"%s\\n\" \"$LINENO\"\n"
    },
    "status": 0,
    "stdout": "1\n3\n3\n3\n",
    "stderr": ""
  },
  {
    "source": "\n\nsource ./lib\nf\nprintf \"%s\\n\" \"$LINENO\"",
    "files": {
      "lib": "printf \"%s\\n\" \"$LINENO\"\nf(){\n printf \"%s\\n\" \"$LINENO\";\n}\nf\n",
      "nested": "printf \"%s\\n\" \"$LINENO\"\nsource ./lib\nprintf \"%s\\n\" \"$LINENO\"\n"
    },
    "status": 0,
    "stdout": "1\n3\n3\n5\n",
    "stderr": ""
  },
  {
    "source": "source ./nested\nf",
    "files": {
      "lib": "printf \"%s\\n\" \"$LINENO\"\nf(){\n printf \"%s\\n\" \"$LINENO\";\n}\nf\n",
      "nested": "printf \"%s\\n\" \"$LINENO\"\nsource ./lib\nprintf \"%s\\n\" \"$LINENO\"\n"
    },
    "status": 0,
    "stdout": "1\n1\n3\n3\n3\n",
    "stderr": ""
  },
  {
    "source": "f(){\n local LINENO=ordinary\n source ./lib\n}\nf\nprintf \"%s\\n\" \"$LINENO\"",
    "files": {
      "lib": "printf \"%s\\n\" \"$LINENO\"\nf(){\n printf \"%s\\n\" \"$LINENO\";\n}\nf\n",
      "nested": "printf \"%s\\n\" \"$LINENO\"\nsource ./lib\nprintf \"%s\\n\" \"$LINENO\"\n"
    },
    "status": 0,
    "stdout": "ordinary\nordinary\n6\n",
    "stderr": ""
  },
  {
    "source": "\n\neval 'source ./lib; printf \"%s\\n\" \"$LINENO\"'",
    "files": {
      "lib": "printf \"%s\\n\" \"$LINENO\"\nf(){\n printf \"%s\\n\" \"$LINENO\";\n}\nf\n",
      "nested": "printf \"%s\\n\" \"$LINENO\"\nsource ./lib\nprintf \"%s\\n\" \"$LINENO\"\n"
    },
    "status": 0,
    "stdout": "1\n3\n3\n",
    "stderr": ""
  },
  {
    "source": "source ./lib | while read -r x; do printf \"%s:%s\\n\" \"$LINENO\" \"$x\"; done",
    "files": {
      "lib": "printf \"%s\\n\" \"$LINENO\"\nf(){\n printf \"%s\\n\" \"$LINENO\";\n}\nf\n",
      "nested": "printf \"%s\\n\" \"$LINENO\"\nsource ./lib\nprintf \"%s\\n\" \"$LINENO\"\n"
    },
    "status": 0,
    "stdout": "1:1\n1:3\n",
    "stderr": ""
  },
  {
    "source": "(source ./lib)\nprintf \"%s\\n\" \"$LINENO\"",
    "files": {
      "lib": "printf \"%s\\n\" \"$LINENO\"\nf(){\n printf \"%s\\n\" \"$LINENO\";\n}\nf\n",
      "nested": "printf \"%s\\n\" \"$LINENO\"\nsource ./lib\nprintf \"%s\\n\" \"$LINENO\"\n"
    },
    "status": 0,
    "stdout": "1\n3\n2\n",
    "stderr": ""
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`LINENO source file ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  for (const [name, body] of Object.entries(fixture.files)) await writeFuseFile(fs, '/' + name, new TextEncoder().encode(body));
  let execution: DurableExecution;
  const commands = new CommandRegistry([createPrintfCommand(), {
    name: 'signal', execute: () => { execution.deliverSignal('USR1'); return { exitCode: 0 }; },
  }]);
  execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 2000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});
