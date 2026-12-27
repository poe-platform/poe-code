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
      "lib": "declare -p BASH_SOURCE; f(){ declare -p BASH_SOURCE; }; f\n"
    },
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"./lib\")\ndeclare -a BASH_SOURCE=([0]=\"./lib\" [1]=\"./lib\")\ndeclare -a BASH_SOURCE=([0]=\"./lib\")\n",
    "stderr": ""
  },
  {
    "source": "source lib; f",
    "files": {
      "lib": "declare -p BASH_SOURCE; f(){ declare -p BASH_SOURCE; }; f\n"
    },
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"lib\")\ndeclare -a BASH_SOURCE=([0]=\"lib\" [1]=\"lib\")\ndeclare -a BASH_SOURCE=([0]=\"lib\")\n",
    "stderr": ""
  },
  {
    "source": "PATH=./path; source lib; f",
    "files": {
      "path/lib": "declare -p BASH_SOURCE; f(){ declare -p BASH_SOURCE; }; f\n"
    },
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"./path/lib\")\ndeclare -a BASH_SOURCE=([0]=\"./path/lib\" [1]=\"./path/lib\")\ndeclare -a BASH_SOURCE=([0]=\"./path/lib\")\n",
    "stderr": ""
  },
  {
    "source": "PATH=/missing; source lib; f",
    "files": {
      "lib": "declare -p BASH_SOURCE; f(){ declare -p BASH_SOURCE; }; f\n"
    },
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"lib\")\ndeclare -a BASH_SOURCE=([0]=\"lib\" [1]=\"lib\")\ndeclare -a BASH_SOURCE=([0]=\"lib\")\n",
    "stderr": ""
  },
  {
    "source": "source ./path/../lib; f",
    "files": {
      "path/empty": "",
      "lib": "declare -p BASH_SOURCE; f(){ declare -p BASH_SOURCE; }; f\n"
    },
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"./path/../lib\")\ndeclare -a BASH_SOURCE=([0]=\"./path/../lib\" [1]=\"./path/../lib\")\ndeclare -a BASH_SOURCE=([0]=\"./path/../lib\")\n",
    "stderr": ""
  },
  {
    "source": "source ./first; f; source ./second; f; declare -p BASH_SOURCE",
    "files": {
      "first": "f(){ printf \"<%s>\" \"${BASH_SOURCE[@]}\"; }; f\n",
      "second": "f(){ printf \"<%s>\" \"${BASH_SOURCE[@]}\"; }; f\n"
    },
    "status": 0,
    "stdout": "<./first><./first><./first><./second><./second><./second>declare -a BASH_SOURCE=()\n",
    "stderr": ""
  },
  {
    "source": "source ./lib; g; f",
    "files": {
      "lib": "eval 'f(){ printf \"<%s>\" \"${BASH_SOURCE[@]}\"; };'; g(){ f; }; g\n"
    },
    "status": 0,
    "stdout": "<./lib><./lib><./lib><./lib><./lib><./lib>",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_SOURCE; }; source ./lib; f; eval 'f' ",
    "files": {
      "lib": "f; eval 'f'\n"
    },
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\" [1]=\"./lib\")\ndeclare -a BASH_SOURCE=([0]=\"environment\" [1]=\"./lib\")\ndeclare -a BASH_SOURCE=([0]=\"environment\")\ndeclare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": ""
  },
  {
    "source": "source ./first; f",
    "files": {
      "first": "source ./second; f\n",
      "second": "f(){ declare -p BASH_SOURCE; }; f\n"
    },
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"./second\" [1]=\"./second\" [2]=\"./first\")\ndeclare -a BASH_SOURCE=([0]=\"./second\" [1]=\"./first\")\ndeclare -a BASH_SOURCE=([0]=\"./second\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ source ./lib; }; f; g",
    "files": {
      "lib": "unset FUNCNAME; g(){ declare -p BASH_SOURCE; }; g\n"
    },
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"./lib\" [1]=\"./lib\" [2]=\"environment\")\ndeclare -a BASH_SOURCE=([0]=\"./lib\")\n",
    "stderr": ""
  },
  {
    "source": "source ./lib; f; declare -p BASH_SOURCE",
    "files": {
      "lib": "f(){ declare -p BASH_SOURCE; }; return 7\n"
    },
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"./lib\")\ndeclare -a BASH_SOURCE=()\n",
    "stderr": ""
  },
  {
    "source": "source ./lib; f; declare -p BASH_SOURCE",
    "files": {
      "lib": "shopt -s expand_aliases\nalias show='declare -p BASH_SOURCE'\nf(){ show; }\nf\n"
    },
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"./lib\" [1]=\"./lib\")\ndeclare -a BASH_SOURCE=([0]=\"./lib\")\ndeclare -a BASH_SOURCE=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -n ref=\"BASH_SOURCE[0]\"; unset ref; g; declare -p BASH_SOURCE; }; g(){ declare -p BASH_SOURCE; }; f",
    "files": {},
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\ndeclare -a BASH_SOURCE=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -n ref=BASH_SOURCE; unset \"ref[0]\"; declare -p BASH_SOURCE; }; f",
    "files": {},
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": "unset: ref: cannot unset\n"
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`source origin ${index}, restore=${restore}`, async () => {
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


test('raw source filenames survive a return and a fresh restored function call', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const bytes = (text: string): number[] => [...new TextEncoder().encode(text)];
  const source = Uint8Array.from([...bytes("source './x"), 255, ...bytes("'; f")]);
  await writeFuseFile(fs, '/x', new TextEncoder().encode('f(){ printf "%s" "$BASH_SOURCE"; }'));
  // Expose a byte filename through the borrowed filesystem's lookup contract.
  const lookup = fs.lookup.bind(fs);
  fs.lookup = (parent, name, options) => lookup(parent, name.length === 2 && name[0] === 120 && name[1] === 255 ? Uint8Array.of(120) : name, options);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual([...execution.result.stdout], [46, 47, 120, 255]);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('identical source text retains separate filenames without rereading completed source effects', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'effect', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const body = 'f(){ printf "%s\\n" "$BASH_SOURCE"; }; effect', source = 'source ./first; f; source ./second; f';
  await writeFuseFile(fs, '/first', new TextEncoder().encode(body));
  await writeFuseFile(fs, '/second', new TextEncoder().encode(body));
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500; count++) {
      const event = await execution.step();
      if (event.kind === 'source-enter') await writeFuseFile(fs, event.path as string, new TextEncoder().encode('exit 99'));
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands, invocations: execution.invocations });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 2);
    assert.equal(new TextDecoder().decode(execution.result.stdout), './first\n./second\n');
    const state = JSON.parse(execution.snapshot());
    assert.ok(state.sources.some((entry: { filename: string }) => entry.filename === './first'));
    assert.ok(state.sources.some((entry: { filename: string }) => entry.filename === './second'));
  } finally { await fs.destroy(); }
});

test('source snapshots reject missing filenames and forged active source stacks', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'source ./body';
  await writeFuseFile(fs, '/body', new TextEncoder().encode('f(){ :; }; f'));
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && event.args[0] === ':') break;
    }
    const snapshot = execution.snapshot();
    assert.deepEqual(JSON.parse(snapshot).variables.BASH_SOURCE.elements, [['0', './body'], ['1', './body']]);
    for (const mutation of ['filename', 'filename-type', 'filename-empty', 'filename-nul', 'frame-name', 'source-name', 'marker', 'unassigned', 'version']) {
      const state = JSON.parse(snapshot);
      if (mutation === 'filename') delete state.sources[0].filename;
      if (mutation === 'filename-type') state.sources[0].filename = {};
      if (mutation === 'filename-empty') state.sources[0].filename = '';
      if (mutation === 'filename-nul') state.sources[0].filename = '\0';
      if (mutation === 'frame-name') delete state.frames.find((frame: { kind: string }) => frame.kind === 'source').name;
      if (mutation === 'source-name') state.variables.BASH_SOURCE.elements[0][1] = '/wrong';
      if (mutation === 'marker') delete state.variables.BASH_SOURCE.callStack;
      if (mutation === 'unassigned') state.variables.BASH_SOURCE.unassigned = true;
      if (mutation === 'version') state.version--;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
  } finally { await fs.destroy(); }
});
