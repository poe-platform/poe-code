import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results. The signal command delivers USR1 through the host.
const cases = [
  {
    "source": "read -r x <<EOF\n$LINENO\nEOF\nprintf \"%s\\n\" \"$x\"",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "\n\nread -r x <<EOF\n$LINENO\nEOF\nprintf \"%s\\n\" \"$x\"",
    "status": 0,
    "stdout": "3\n",
    "stderr": ""
  },
  {
    "source": "\n\nread -r x <<EOF\n$(printf \"%s\" \"$LINENO\")\nEOF\nprintf \"%s\\n\" \"$x\"",
    "status": 0,
    "stdout": "3\n",
    "stderr": ""
  },
  {
    "source": "read -r x < <(\nprintf \"%s\\n\" \"$LINENO\"\n)\nprintf \"%s\\n\" \"$x\"",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "printf \"%s\\n\" \"${x:-$(\nprintf \"%s\\n\" \"$LINENO\"\n)}\"",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "export x=${x:-$(\nprintf \"%s\\n\" \"$LINENO\"\n)}\nprintf \"%s\\n\" \"$x\"",
    "status": 0,
    "stdout": "3\n",
    "stderr": ""
  },
  {
    "source": "export x=$(\n export y=$(\n printf \"%s\" \"$LINENO\"\n)\n printf \"%s\\n\" \"$y\"\n)\nprintf \"%s\\n\" \"$x\"",
    "status": 0,
    "stdout": "6\n",
    "stderr": ""
  },
  {
    "source": "x=$(\n export y=$(\n printf \"%s\" \"$LINENO\"\n) z=$(\n printf \"%s\" \"$LINENO\"\n)\n printf \"%s/%s\\n\" \"$y\" \"$z\"\n)\nprintf \"%s\\n\" \"$x\"",
    "status": 0,
    "stdout": "8/8\n",
    "stderr": ""
  },
  {
    "source": "printf \"%s\\n\" \"$(\n export y=$(\n printf \"%s\" \"$LINENO\"\n) z=$(\n printf \"%s\" \"$LINENO\"\n)\n printf \"%s/%s\\n\" \"$y\" \"$z\"\n)\"",
    "status": 0,
    "stdout": "1/1\n",
    "stderr": ""
  },
  {
    "source": "f(){\n export x=$(\n printf \"%s\\n\" \"$LINENO\"\n)\n printf \"%s\\n\" \"$x\";\n}\nf",
    "status": 0,
    "stdout": "4\n",
    "stderr": ""
  },
  {
    "source": "export x=$(\nprintf \"%s\" \"$LINENO\"\n) y=$(\nprintf \"%s\" \"$LINENO\"\n)\nprintf \"%s/%s\\n\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "3/3\n",
    "stderr": ""
  },
  {
    "source": "export x=hello y=$(\nprintf \"%s\" \"$LINENO\"\n)\nprintf \"%s/%s\\n\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "hello/1\n",
    "stderr": ""
  },
  {
    "source": "export x=\"$LINENO\nx\" y=$LINENO\nprintf \"%s/%s\\n\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "2\nx/2\n",
    "stderr": ""
  },
  {
    "source": "read -r x < <(\nprintf \"%s \" \"$LINENO\"\nprintf \"%s\\n\" \"$LINENO\"\n)\nprintf \"%s\\n\" \"$x\"",
    "status": 0,
    "stdout": "1 2\n",
    "stderr": ""
  },
  {
    "source": "read -r x <<EOF\n$(\nprintf \"%s \" \"$LINENO\"\nprintf \"%s\\n\" \"$LINENO\"\n)\nEOF\nprintf \"%s\\n\" \"$x\"",
    "status": 0,
    "stdout": "2 3\n",
    "stderr": ""
  },
  {
    "source": "read -r x <<EOF\n$(f(){ printf \"%s\" \"$LINENO\"; }; f)\nEOF\nprintf \"%s\\n\" \"$x\"",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "read -r x <<EOF\n`printf \"%s\" \"$LINENO\"`\nEOF\nprintf \"%s\\n\" \"$x\"",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "read -r x <<EOF\n$(printf \"%s\" \"$(printf \"%s\" \"$LINENO\")\")\nEOF\nprintf \"%s\\n\" \"$x\"",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "read -r x <<EOF\n$(printf \"%s\" \"`printf \"%s\" \"$LINENO\"`\")\nEOF\nprintf \"%s\\n\" \"$x\"",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "read -r x <<EOF\n`export y=$LINENO; printf \"%s\" \"$y\"`\nEOF\nprintf \"%s\\n\" \"$x\"",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`LINENO nested expansion ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let execution: DurableExecution;
  const commands = new CommandRegistry([createPrintfCommand(), {
    name: 'signal', execute: () => { execution.deliverSignal('USR1'); return { exitCode: 0 }; },
  }]);
  execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 2000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});
