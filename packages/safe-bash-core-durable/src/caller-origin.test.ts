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
      "lib": "caller; caller 0; printf \"status=%s\\n\" \"$?\"; f(){ caller; caller 0; printf \"status=%s\\n\" \"$?\"; }; f\n"
    },
    "status": 0,
    "stdout": "1 NULL\nstatus=1\n1 ./lib\n1 source ./lib\nstatus=0\n1 NULL\nstatus=1\n",
    "stderr": ""
  },
  {
    "source": "PATH=./path; source lib; f",
    "files": {
      "path/lib": "caller; caller 0; printf \"status=%s\\n\" \"$?\"; f(){ caller; caller 0; printf \"status=%s\\n\" \"$?\"; }; f\n"
    },
    "status": 0,
    "stdout": "1 NULL\nstatus=1\n1 ./path/lib\n1 source ./path/lib\nstatus=0\n1 NULL\nstatus=1\n",
    "stderr": ""
  },
  {
    "source": "source ./first; f; source ./second; f; caller; caller 0; printf \"status=%s\\n\" \"$?\"",
    "files": {
      "first": "f(){ printf \"<%s>\" \"${BASH_LINENO[@]}\"; }; f\n",
      "second": "f(){ printf \"<%s>\" \"${BASH_LINENO[@]}\"; }; f\n"
    },
    "status": 0,
    "stdout": "<1><1><1><1><1><1>status=1\n",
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
    "source": "source ./first; f",
    "files": {
      "first": "source ./second; f\n",
      "second": "f(){ caller; caller 0; printf \"status=%s\\n\" \"$?\"; }; f\n"
    },
    "status": 0,
    "stdout": "1 ./second\n1 source ./second\nstatus=0\n1 ./first\n1 source ./first\nstatus=0\n1 NULL\nstatus=1\n",
    "stderr": ""
  },
  {
    "source": "f(){ source ./lib; }; f; g",
    "files": {
      "lib": "unset FUNCNAME; g(){ caller; caller 0; printf \"status=%s\\n\" \"$?\"; }; g\n"
    },
    "status": 0,
    "stdout": "1 ./lib\nstatus=1\n1 NULL\nstatus=1\n",
    "stderr": ""
  },
  {
    "source": "\n\nsource ./lib\nf\n\nf",
    "files": {
      "lib": "\n\nf(){\n caller; caller 0; printf \"status=%s\\n\" \"$?\";\n};\nf\n"
    },
    "status": 0,
    "stdout": "6 ./lib\n6 source ./lib\nstatus=0\n4 NULL\nstatus=1\n6 NULL\nstatus=1\n",
    "stderr": ""
  },
  {
    "source": "\n\nsource ./lib\n\nf",
    "files": {
      "lib": "g(){ caller; caller 0; printf \"status=%s\\n\" \"$?\"; };\n\neval 'f(){\n g;\n}; f\nf'\n"
    },
    "status": 0,
    "stdout": "7 ./lib\n7 f ./lib\nstatus=0\n7 ./lib\n7 f ./lib\nstatus=0\n7 ./lib\n7 f ./lib\nstatus=0\n",
    "stderr": ""
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`caller origin ${index}, restore=${restore}`, async () => {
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

test('caller preserves byte source labels after source returns', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const bytes = (text: string): number[] => [...new TextEncoder().encode(text)];
  const source = Uint8Array.from([...bytes("source './lib"), 255, ...bytes("'; outer")]);
  await writeFuseFile(fs, '/lib', new TextEncoder().encode('inner(){ caller 0; }; outer(){ inner; }; outer'));
  const lookup = fs.lookup.bind(fs);
  fs.lookup = (parent, name, options) => lookup(parent, name.length === 4 && name[0] === 108 && name[3] === 255 ? Uint8Array.from(bytes('lib')) : name, options);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands });
    }
    const row = [...bytes('1 outer ./lib'), 255, 10];
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual([...execution.result.stdout], [...row, ...row]);
    assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('caller output survives queued writes while signals remove the next caller name', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `set -o pipefail; f(){ caller 0; caller 0; }; g(){ trap 'unset "FUNCNAME[1]"' USR1; f; }; g | while IFS= read -r row; do declare -p row; done`;
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } }), signalled = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'before-shell-write' && event.task) { execution.deliverSignal('USR1', event.task); signalled = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands });
    }
    assert.equal(signalled, true); assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -- row="1 g environment"\n');
    assert.equal(execution.result.exitCode, 1); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('caller follows builtin selection and resumes output through a bounded pipe', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `f(){ builtin caller 0; }; g(){ f; }; g | while IFS= read -r row; do declare -p row; done; enable -n caller; type -t caller; enable caller; type -t caller`;
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -- row="1 g environment"\nbuiltin\n');
    assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

