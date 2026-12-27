import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded native source labels, independent of the filesystem's resolved paths.
const cases: { source: string; files: Record<string, string>; status: number; stdout: string; stderr: string }[] = [
  {
    "source": "source ./lib; f",
    "files": {
      "lib": "declare -p BASH_LINENO; f(){ declare -p BASH_LINENO; }; f\n"
    },
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\" [1]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "source lib; f",
    "files": {
      "lib": "declare -p BASH_LINENO; f(){ declare -p BASH_LINENO; }; f\n"
    },
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\" [1]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "PATH=./path; source lib; f",
    "files": {
      "path/lib": "declare -p BASH_LINENO; f(){ declare -p BASH_LINENO; }; f\n"
    },
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\" [1]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "PATH=/missing; source lib; f",
    "files": {
      "lib": "declare -p BASH_LINENO; f(){ declare -p BASH_LINENO; }; f\n"
    },
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\" [1]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "source ./path/../lib; f",
    "files": {
      "path/empty": "",
      "lib": "declare -p BASH_LINENO; f(){ declare -p BASH_LINENO; }; f\n"
    },
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\" [1]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "source ./first; f; source ./second; f; declare -p BASH_LINENO",
    "files": {
      "first": "f(){ printf \"<%s>\" \"${BASH_LINENO[@]}\"; }; f\n",
      "second": "f(){ printf \"<%s>\" \"${BASH_LINENO[@]}\"; }; f\n"
    },
    "status": 0,
    "stdout": "<1><1><1><1><1><1>declare -a BASH_LINENO=()\n",
    "stderr": ""
  },
  {
    "source": "source ./lib; g; f",
    "files": {
      "lib": "eval 'f(){ printf \"<%s>\" \"${BASH_LINENO[@]}\"; };'; g(){ f; }; g\n"
    },
    "status": 0,
    "stdout": "<1><1><1><1><1><1>",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; }; source ./lib; f; eval 'f' ",
    "files": {
      "lib": "f; eval 'f'\n"
    },
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\" [1]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\" [1]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "source ./first; f",
    "files": {
      "first": "source ./second; f\n",
      "second": "f(){ declare -p BASH_LINENO; }; f\n"
    },
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\" [1]=\"1\" [2]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\" [1]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ source ./lib; }; f; g",
    "files": {
      "lib": "unset FUNCNAME; g(){ declare -p BASH_LINENO; }; g\n"
    },
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\" [1]=\"1\" [2]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "source ./lib; f; declare -p BASH_LINENO",
    "files": {
      "lib": "f(){ declare -p BASH_LINENO; }; return 7\n"
    },
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\ndeclare -a BASH_LINENO=()\n",
    "stderr": ""
  },
  {
    "source": "source ./lib; f; declare -p BASH_LINENO",
    "files": {
      "lib": "shopt -s expand_aliases\nalias show='declare -p BASH_LINENO'\nf(){ show; }\nf\n"
    },
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"4\" [1]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\")\ndeclare -a BASH_LINENO=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -n ref=\"BASH_LINENO[0]\"; unset ref; g; declare -p BASH_LINENO; }; g(){ declare -p BASH_LINENO; }; f",
    "files": {},
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\ndeclare -a BASH_LINENO=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -n ref=BASH_LINENO; unset \"ref[0]\"; declare -p BASH_LINENO; }; f",
    "files": {},
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": "unset: ref: cannot unset\n"
  },
  {
    "source": "\n\nsource ./lib\nf\n\nf",
    "files": {
      "lib": "\n\nf(){\n declare -p BASH_LINENO;\n};\nf\n"
    },
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"6\" [1]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"4\")\ndeclare -a BASH_LINENO=([0]=\"6\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\neval \"f\"\n\neval \"f\"",
    "files": {},
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"5\")\n",
    "stderr": ""
  },
  {
    "source": "\n\nsource ./lib\n\nf",
    "files": {
      "lib": "g(){ declare -p BASH_LINENO; };\n\neval 'f(){\n g;\n}; f\nf'\n"
    },
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"7\" [1]=\"8\" [2]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"7\" [1]=\"9\" [2]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"7\" [1]=\"5\")\n",
    "stderr": ""
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`line origin ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    for (const [name, body] of Object.entries(fixture.files)) {
      if (name.includes('/')) await mkdirFusePath(fs, '/' + name.slice(0, name.lastIndexOf('/')), { recursive: true });
      await writeFuseFile(fs, '/' + name, new TextEncoder().encode(body));
    }
    let execution = new DurableExecution(fixture.source, { fs, commands });
    for (let count = 0; count < 1000; count++) {
      const event = await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});

test('line stack snapshots reject forged positions, origins, and array ownership', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "f(){ :; };\n\neval ':\nf'";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands });
      if (event.kind === 'before-dispatch' && JSON.parse(execution.snapshot()).variables.BASH_LINENO.elements.length) break;
    }
    const snapshot = execution.snapshot();
    assert.deepEqual(JSON.parse(snapshot).variables.BASH_LINENO.elements, [['0', '5']]);
    for (const mutation of ['missing', 'negative', 'fraction', 'overflow', 'type', 'origin', 'line', 'index', 'marker', 'unassigned', 'owner', 'version']) {
      const state = JSON.parse(snapshot);
      if (mutation === 'missing') delete state.sources[0].lineOffset;
      if (mutation === 'negative') state.sources[0].lineOffset = -1;
      if (mutation === 'fraction') state.sources[0].lineOffset = 0.5;
      if (mutation === 'overflow') state.sources[0].lineOffset = Number.MAX_SAFE_INTEGER;
      if (mutation === 'type') state.sources[0].lineOffset = '3';
      if (mutation === 'origin') state.sources.at(-1).lineOffset++;
      if (mutation === 'line') state.variables.BASH_LINENO.elements[0][1] = '99';
      if (mutation === 'index') state.variables.BASH_LINENO.elements[0][0] = '1';
      if (mutation === 'marker') delete state.variables.BASH_LINENO.callStack;
      if (mutation === 'unassigned') state.variables.BASH_LINENO.unassigned = true;
      if (mutation === 'owner') state.variables.wrong = state.variables.BASH_LINENO;
      if (mutation === 'version') state.version--;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
  } finally { await fs.destroy(); }
});

test('text and byte source positions count lines independently of character width', async () => {
  const bytes = [...new TextEncoder().encode(": '😀';\nf(){ declare -p BASH_LINENO; };\n\nf")];
  for (const source of [new TextDecoder().decode(Uint8Array.from(bytes)), Uint8Array.from(bytes), Uint8Array.from([58, 32, 39, 255, 39, ...bytes.slice(8)])]) {
    const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
    let execution = new DurableExecution(source, { fs, commands });
    try {
      for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands });
      }
      assert.equal(execution.executionState, 'finished');
      assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -a BASH_LINENO=([0]="4")\n');
      assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stderr.length, 0);
    } finally { await fs.destroy(); }
  }
});


