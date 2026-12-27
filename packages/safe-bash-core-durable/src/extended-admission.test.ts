import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Compact Bash recordings; reference commands never run in the suite.
const cases = [
  {
    "name": "empty group suffix admission",
    "source": "shopt -s extglob; v=; for p in \"@(|a)\" \"+(|a)\" \"@()\" \"+()\" \"+(!(a))\" \"@(!(a)|b)\" \"@(a|*)\" \"+(*)\"; do printf \"<%s>\\n\" \"${v/%$p/<&>}\"; done",
    "stdout": "<>\n<>\n<>\n<>\n<>\n<>\n<>\n<>\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "negative suffix admission",
    "source": "shopt -s extglob; v=a; for p in \"!(a)\" \"+(!(a))\" \"@(!(a)|b)\"; do printf \"<%s>\\n\" \"${v/%$p/<&>}\"; done; v=b; p=\"*(a)!(b)\"; printf \"<%s>\\n\" \"${v/%$p/<&>}\"",
    "stdout": "<a>\n<a>\n<a>\n<b>\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "wildcard before empty groups",
    "source": "shopt -s extglob; for p in \"*@()*\" \"*+()*\" \"*@(a|*)*\" \"*!(a)\" \"*?(a)\"; do for v in \"\" a b; do [[ $v == $p ]]; printf \"%s\\n\" \"$?\"; done; done",
    "stdout": "1\n0\n0\n1\n0\n0\n1\n0\n0\n0\n1\n0\n0\n0\n0\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "case wildcard before groups",
    "source": "shopt -s extglob; for p in \"*@()*\" \"*+()*\" \"*!(a)\"; do for v in \"\" a b; do case $v in $p) printf yes;; *) printf no;; esac; printf \"\\n\"; done; done",
    "stdout": "no\nyes\nyes\nno\nyes\nyes\nyes\nno\nyes\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "retained suffix operands",
    "source": "shopt -s extglob; v=a; p=\"!(a)\"; r=\"<&>\"; printf \"<%s>\\n\" \"${v/%$p/$r}\"; shopt -u patsub_replacement; printf \"<%s>\\n\" \"${v/%$p/$r}\"; v=; p=\"@()\"; printf \"<%s>\\n\" \"${v/%$p/$r}\"",
    "stdout": "<a>\n<a>\n<>\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "empty negative tails",
    "source": "shopt -s extglob; for p in \"*!(a)b\" \"*!()\" \"*!(*)x\" \"**(a)!(b)\" \"*?(a)b\" \"*?()b\"; do [[ \"\" == $p ]]; printf \"%s\\n\" \"$?\"; done",
    "stdout": "0\n0\n0\n0\n1\n1\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "nested optional wildcard tails",
    "source": "shopt -s extglob; for v in \"\" a b ab; do p=\"*?(@()|a)*(b)!(a)\"; [[ $v == $p ]]; printf \"%s:<%s>\\n\" \"$?\" \"${v/%$p/X}\"; done",
    "stdout": "0:<X>\n0:<X>\n0:<X>\n0:<X>\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "multibyte ranges",
    "source": "LC_ALL=C.UTF-8; shopt -s extglob; for v in \"\" \u00e9 \u00e9a a\u00e9; do for p in \"!(\u00e9a)\" \"@()\" \"+(|\u00e9)\" \"*(\u00e9)!(a)\"; do printf \"<%s>\\n\" \"${v/%$p/<&>}\"; done; done",
    "stdout": "<<>>\n<>\n<>\n<<>>\n<<\u00e9>>\n<\u00e9<>>\n<<\u00e9>>\n<<\u00e9>>\n<\u00e9<a>>\n<\u00e9a<>>\n<\u00e9a<>>\n<<\u00e9a>>\n<<a\u00e9>>\n<a\u00e9<>>\n<a<\u00e9>>\n<<a\u00e9>>\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "malformed bytes and recovered multibyte admission",
    "source": "LC_ALL=C.UTF-8; shopt -s extglob; v=$'a\\xff'; printf '%s\\0' \"${v/%@()/X}\" \"${v/%!(a)/X}\"; v=$'\\xffé'; printf '%s\\0' \"${v//?()/X}\"",
    "stdout": [97, 255, 0, 88, 0, 88, 255, 88, 195, 169, 0],
    "stderr": "",
    "status": 0
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`extended match admission ${fixture.name} (restore=${restore})`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 1200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual([...execution.result.stdout], typeof fixture.stdout === 'string' ? [...new TextEncoder().encode(fixture.stdout)] : fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});
