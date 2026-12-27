import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { getCommandArguments } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

// Compact Bash recordings; reference commands never run in the suite.
const cases = [
  {
    "name": "literal and variable",
    "source": "v=abcabc; r=\"<&>\"; shopt -u patsub_replacement; printf \"<%s>\\n\" \"${v/a/&X}\" \"${v//a/$r}\" \"${v/#a/&X}\" \"${v/%c/&X}\"; shopt -s patsub_replacement; printf \"<%s>\\n\" \"${v/a/&X}\" \"${v//a/$r}\"",
    "stdout": "<&Xbcabc>\n<<&>bc<&>bc>\n<&Xbcabc>\n<abcab&X>\n<aXbcabc>\n<<a>bc<a>bc>\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "quoted replacement",
    "source": "v=abc; shopt -u patsub_replacement; printf \"<%s>\\n\" \"${v/a/'&'}\" \"${v/a/\"&\"}\" \"${v/a/\\&}\" \"${v/a/\\\\&}\"; shopt -s patsub_replacement; printf \"<%s>\\n\" \"${v/a/'&'}\" \"${v/a/\"&\"}\" \"${v/a/\\&}\" \"${v/a/\\\\&}\"",
    "stdout": "<&bc>\n<&bc>\n<&bc>\n<\\&bc>\n<&bc>\n<&bc>\n<&bc>\n<\\abc>\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "expanded escapes",
    "source": "v=abc; r='\\&'; shopt -u patsub_replacement; printf \"<%s>\\n\" \"${v/a/$r}\" \"${v/a/\"$r\"}\"; r='\\\\&'; printf \"<%s>\\n\" \"${v/a/$r}\" \"${v/a/\"$r\"}\"; shopt -s patsub_replacement; printf \"<%s>\\n\" \"${v/a/$r}\" \"${v/a/\"$r\"}\"",
    "stdout": "<\\&bc>\n<\\&bc>\n<\\\\&bc>\n<\\\\&bc>\n<\\abc>\n<\\\\&bc>\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "scope",
    "source": "v=abc; (shopt -u patsub_replacement; printf \"<%s>\\n\" \"${v/a/&X}\"); printf \"<%s>\\n\" \"${v/a/&X}\"; f(){ shopt -u patsub_replacement; }; f; printf \"<%s>\\n\" \"${v/a/&X}\"",
    "stdout": "<&Xbc>\n<aXbc>\n<&Xbc>\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "array and quoted fields",
    "source": "a=(abc ax); shopt -u patsub_replacement; printf \"<%s>\\n\" \"${a[@]/a/& X}\"; shopt -s patsub_replacement; printf \"<%s>\\n\" \"${a[@]/a/& X}\"",
    "stdout": "<& Xbc>\n<& Xx>\n<a Xbc>\n<a Xx>\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "empty and extended",
    "source": "shopt -s extglob; shopt -u patsub_replacement; v=abc; printf \"<%s>\\n\" \"${v//?(a)/&X}\" \"${v/%?(z)/&X}\"",
    "stdout": "<&X&Xb&Xc>\n<abc&X>\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "replacement nested changes",
    "source": "v=abc; shopt -u patsub_replacement; printf \"<%s>\\n\" \"${v/a/$(shopt -s patsub_replacement; printf \"&X\")}\"; shopt -q patsub_replacement; printf \"%s\\n\" \"$?\"",
    "stdout": "<&Xbc>\n1\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "option listing",
    "source": "shopt -p patsub_replacement; shopt -u patsub_replacement; shopt -p patsub_replacement; shopt -q patsub_replacement; printf \"%s\\n\" \"$?\"",
    "stdout": "shopt -s patsub_replacement\nshopt -u patsub_replacement\n1\n",
    "stderr": "",
    "status": 0
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`patsub_replacement ${fixture.name} (restore=${restore})`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 1200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});

for (const enabled of [false, true]) test(`replacement selection survives a signal changing patsub_replacement from ${enabled}`, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `v=abc; r='\\&'; shopt -${enabled ? 's' : 'u'} patsub_replacement; trap 'shopt -${enabled ? 'u' : 's'} patsub_replacement' USR1; record "\${v/a/$r}"; record "\${v/a/$r}"`;
  let execution = new DurableExecution(source, { fs, commands }), sent = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!sent && event.kind === 'before-parameter-match') { execution.deliverSignal('USR1'); sent = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(sent, true); assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, enabled ? [['&bc'], ['\\&bc']] : [['\\&bc'], ['&bc']]);
  } finally { await fs.destroy(); }
});

test('replacement option preserves raw input and replacement bytes', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 };
  } }]);
  const source = "v=$'a\\xff'; r=$'\\xfe&'; shopt -u patsub_replacement; record \"${v/a/$r}\"; shopt -s patsub_replacement; record \"${v/a/$r}\"";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [[[254, 38, 255]], [[254, 97, 255]]]);
  } finally { await fs.destroy(); }
});

test('replacement snapshots reject invalid option and expansion mode', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'shopt -u patsub_replacement; v=abc; : "${v/a/&X}"';
  let execution = new DurableExecution(source, { fs, commands }), checked = false;
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(), snapshot = execution.snapshot();
      if (event.kind === 'before-parameter-match') {
        checked = true;
        for (const target of ['option', 'mode', 'version']) {
          const candidate = JSON.parse(snapshot);
          if (target === 'option') candidate.patsub_replacement = 0;
          else if (target === 'mode') candidate.frames.at(-1).mode = 'fields';
          else candidate.version = 155;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(candidate), { fs, commands }), TypeError);
        }
      }
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
    }
    assert.equal(checked, true); assert.equal(execution.executionState, 'finished');
  } finally { await fs.destroy(); }
});
