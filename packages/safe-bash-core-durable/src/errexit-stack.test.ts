import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 EXIT views after ordinary function failures and binary rejection.
const cases = [
  {
    "failure": "false",
    "layout": "single",
    "source": "set -e;  set -- root; x=outer; trap 'printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"' EXIT; h(){ printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; }; f(){ local x=inner;  false; }; f farg",
    "status": 1,
    "stdout": "1|f|environment|1|1|farg|farg|outer;",
    "diagnostic": false
  },
  {
    "failure": "false",
    "layout": "nested",
    "source": "set -e;  set -- root; x=outer; trap 'printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"' EXIT; h(){ printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; }; f(){ local x=inner;  false; }; g(){ local x=g; f farg; }; g garg",
    "status": 1,
    "stdout": "1|f g|environment environment|1 1|1|farg|farg|outer;",
    "diagnostic": false
  },
  {
    "failure": "false",
    "layout": "helper",
    "source": "set -e;  set -- root; x=outer; trap 'printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; h hook; printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"' EXIT; h(){ printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; }; f(){ local x=inner;  false; }; f farg",
    "status": 1,
    "stdout": "1|f|environment|1|1|farg|farg|outer;0|h f|environment environment|1 1|1|farg|hook|outer;0||environment|1|1|farg|farg|outer;",
    "diagnostic": false
  },
  {
    "failure": "false",
    "layout": "unset",
    "source": "set -e;  set -- root; x=outer; trap 'printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"' EXIT; h(){ printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; }; f(){ local x=inner; unset FUNCNAME; false; }; f farg",
    "status": 1,
    "stdout": "1||environment|1|1|farg|farg|outer;",
    "diagnostic": false
  },
  {
    "failure": "false",
    "layout": "hole",
    "source": "set -e;  set -- root; x=outer; trap 'printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"' EXIT; h(){ printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; }; f(){ local x=inner; unset 'FUNCNAME[0]'; false; }; f farg",
    "status": 1,
    "stdout": "1||environment|1|1|farg|farg|outer;",
    "diagnostic": false
  },
  {
    "failure": "false",
    "layout": "debug",
    "source": "set -e; shopt -s extdebug; set -- root; x=outer; trap 'printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"' EXIT; h(){ printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; }; f(){ local x=inner;  false; }; f farg",
    "status": 1,
    "stdout": "1|f|environment|1|1 0|farg|farg|outer;",
    "diagnostic": false
  },
  {
    "failure": "false",
    "layout": "subshell",
    "source": "set -e;  set -- root; x=outer; trap 'printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"' EXIT; h(){ printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; }; f(){ local x=inner;  false; }; (f farg)",
    "status": 1,
    "stdout": "1||||1|root|root|outer;",
    "diagnostic": false
  },
  {
    "failure": "false",
    "layout": "pipeline",
    "source": "set -e;  set -- root; x=outer; trap 'printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"' EXIT; h(){ printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; }; f(){ local x=inner;  false; }; f farg | :",
    "status": 0,
    "stdout": "0||||1|root|root|outer;",
    "diagnostic": false
  },
  {
    "failure": "((0))",
    "layout": "single",
    "source": "set -e;  set -- root; x=outer; trap 'printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"' EXIT; h(){ printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; }; f(){ local x=inner;  ((0)); }; f farg",
    "status": 1,
    "stdout": "1|f|environment|1|1|farg|farg|outer;",
    "diagnostic": false
  },
  {
    "failure": "((0))",
    "layout": "nested",
    "source": "set -e;  set -- root; x=outer; trap 'printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"' EXIT; h(){ printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; }; f(){ local x=inner;  ((0)); }; g(){ local x=g; f farg; }; g garg",
    "status": 1,
    "stdout": "1|f g|environment environment|1 1|1|farg|farg|outer;",
    "diagnostic": false
  },
  {
    "failure": "((0))",
    "layout": "helper",
    "source": "set -e;  set -- root; x=outer; trap 'printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; h hook; printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"' EXIT; h(){ printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; }; f(){ local x=inner;  ((0)); }; f farg",
    "status": 1,
    "stdout": "1|f|environment|1|1|farg|farg|outer;0|h f|environment environment|1 1|1|farg|hook|outer;0||environment|1|1|farg|farg|outer;",
    "diagnostic": false
  },
  {
    "failure": "((0))",
    "layout": "unset",
    "source": "set -e;  set -- root; x=outer; trap 'printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"' EXIT; h(){ printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; }; f(){ local x=inner; unset FUNCNAME; ((0)); }; f farg",
    "status": 1,
    "stdout": "1||environment|1|1|farg|farg|outer;",
    "diagnostic": false
  },
  {
    "failure": "((0))",
    "layout": "hole",
    "source": "set -e;  set -- root; x=outer; trap 'printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"' EXIT; h(){ printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; }; f(){ local x=inner; unset 'FUNCNAME[0]'; ((0)); }; f farg",
    "status": 1,
    "stdout": "1||environment|1|1|farg|farg|outer;",
    "diagnostic": false
  },
  {
    "failure": "((0))",
    "layout": "debug",
    "source": "set -e; shopt -s extdebug; set -- root; x=outer; trap 'printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"' EXIT; h(){ printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; }; f(){ local x=inner;  ((0)); }; f farg",
    "status": 1,
    "stdout": "1|f|environment|1|1 0|farg|farg|outer;",
    "diagnostic": false
  },
  {
    "failure": "((0))",
    "layout": "subshell",
    "source": "set -e;  set -- root; x=outer; trap 'printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"' EXIT; h(){ printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; }; f(){ local x=inner;  ((0)); }; (f farg)",
    "status": 1,
    "stdout": "1||||1|root|root|outer;",
    "diagnostic": false
  },
  {
    "failure": "((0))",
    "layout": "pipeline",
    "source": "set -e;  set -- root; x=outer; trap 'printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"' EXIT; h(){ printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; }; f(){ local x=inner;  ((0)); }; f farg | :",
    "status": 0,
    "stdout": "0||||1|root|root|outer;",
    "diagnostic": false
  },
  {
    "failure": "source /binary",
    "layout": "single",
    "source": "set -e;  set -- root; x=outer; trap 'printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"' EXIT; h(){ printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; }; f(){ local x=inner;  source /binary; }; f farg",
    "status": 126,
    "stdout": "126|f|environment|1|1|farg|farg|outer;",
    "diagnostic": true
  },
  {
    "failure": "source /binary",
    "layout": "nested",
    "source": "set -e;  set -- root; x=outer; trap 'printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"' EXIT; h(){ printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; }; f(){ local x=inner;  source /binary; }; g(){ local x=g; f farg; }; g garg",
    "status": 126,
    "stdout": "126|f g|environment environment|1 1|1|farg|farg|outer;",
    "diagnostic": true
  },
  {
    "failure": "source /binary",
    "layout": "helper",
    "source": "set -e;  set -- root; x=outer; trap 'printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; h hook; printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"' EXIT; h(){ printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; }; f(){ local x=inner;  source /binary; }; f farg",
    "status": 126,
    "stdout": "126|f|environment|1|1|farg|farg|outer;0|h f|environment environment|1 1|1|farg|hook|outer;0||environment|1|1|farg|farg|outer;",
    "diagnostic": true
  },
  {
    "failure": "source /binary",
    "layout": "unset",
    "source": "set -e;  set -- root; x=outer; trap 'printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"' EXIT; h(){ printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; }; f(){ local x=inner; unset FUNCNAME; source /binary; }; f farg",
    "status": 126,
    "stdout": "126||environment|1|1|farg|farg|outer;",
    "diagnostic": true
  },
  {
    "failure": "source /binary",
    "layout": "hole",
    "source": "set -e;  set -- root; x=outer; trap 'printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"' EXIT; h(){ printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; }; f(){ local x=inner; unset 'FUNCNAME[0]'; source /binary; }; f farg",
    "status": 126,
    "stdout": "126||environment|1|1|farg|farg|outer;",
    "diagnostic": true
  },
  {
    "failure": "source /binary",
    "layout": "debug",
    "source": "set -e; shopt -s extdebug; set -- root; x=outer; trap 'printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"' EXIT; h(){ printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; }; f(){ local x=inner;  source /binary; }; f farg",
    "status": 126,
    "stdout": "126|f|environment|1|1 0|farg|farg|outer;",
    "diagnostic": true
  },
  {
    "failure": "source /binary",
    "layout": "subshell",
    "source": "set -e;  set -- root; x=outer; trap 'printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"' EXIT; h(){ printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; }; f(){ local x=inner;  source /binary; }; (f farg)",
    "status": 126,
    "stdout": "126||||1|root|root|outer;",
    "diagnostic": true
  },
  {
    "failure": "source /binary",
    "layout": "pipeline",
    "source": "set -e;  set -- root; x=outer; trap 'printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"' EXIT; h(){ printf \"%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\" \"$1\" \"$x\"; }; f(){ local x=inner;  source /binary; }; f farg | :",
    "status": 0,
    "stdout": "0||||1|root|root|outer;",
    "diagnostic": true
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`errexit call stack: ${fixture.failure}, ${fixture.layout}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(), { name: 'false', execute: () => ({ exitCode: 1 }) }]);
  try {
    await writeFuseFile(fs, '/binary', new Uint8Array(513));
    let execution = new DurableExecution(fixture.source, { fs, commands });
    if (!restore) await execution.run();
    else for (let count = 0; count < 5000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(execution.result.stderr.length > 0, fixture.diagnostic);
  } finally { await fs.destroy(); }
});

for (const debug of [false, true]) for (const boundary of ['before-unwind', 'trap-enter', 'before-dispatch'] as const) for (const action of ['resume', 'STOP', 'KILL', 'abort'] as const) test(`errexit stack recovery: debug=${debug}, ${boundary}, ${action}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), rows: string[][] = [];
  let failures = 0;
  const commands = new CommandRegistry([
    { name: 'fail', execute() { failures++; return { exitCode: 7 }; } },
    { name: 'record', execute(context) { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `set -e; ${debug ? 'shopt -s extdebug;' : ''} trap 'record "$?" "${'${FUNCNAME[*]}'}" "${'${BASH_ARGV[*]}'}" "$1"' EXIT; f(){ fail; }; g(){ f inner; }; g outer`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 1000; count++) {
      const event = await execution.step();
      const saved = JSON.parse(execution.snapshot());
      const archived = saved.frames.some((frame: { cleanup?: { calls?: unknown[] } }) => frame.cleanup?.calls?.length);
      if (archived && event.kind === boundary && (event.kind !== 'before-dispatch' || event.args[0] === 'record')) { reached = true; break; }
    }
    assert.ok(reached); assert.equal(failures, 1); assert.deepEqual(rows, []);
    const snapshot = execution.snapshot();
    execution = DurableExecution.restore(source, snapshot, { fs, commands, signal: controller.signal });
    if (action === 'abort') {
      const reason = new Error('errexit recovery cancelled'); controller.abort(reason);
      await assert.rejects(execution.run(), error => error === reason);
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
    } else if (action !== 'resume') execution.deliverSignal(action);
    if (action === 'STOP') {
      assert.equal((await execution.step()).kind, 'signal');
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands }); execution.deliverSignal('CONT');
    }
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, action === 'KILL' ? 137 : 7);
    assert.equal(failures, 1); assert.deepEqual(rows, action === 'KILL' ? [] : [['7', 'f g', debug ? 'inner outer' : 'inner', 'inner']]);
  } finally { await fs.destroy(); }
});

for (const mutation of ['missing', 'kind', 'name', 'body', 'command', 'args', 'count', 'extra'] as const) test(`errexit stack rejects corrupt retained calls: ${mutation}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `set -e; shopt -s extdebug; trap ':' EXIT; f(){ ((0)); }; f arg`;
  try {
    const execution = new DurableExecution(source, { fs, commands });
    let reached = false;
    for (let count = 0; count < 1000; count++) if ((await execution.step()).kind === 'trap-enter') { reached = true; break; }
    assert.ok(reached);
    const saved = JSON.parse(execution.snapshot()), cleanup = saved.frames.find((frame: { cleanup?: unknown }) => frame.cleanup).cleanup;
    const call = cleanup.calls[0]; assert.equal(call.name, 'f');
    if (mutation === 'missing') delete cleanup.calls;
    else if (mutation === 'kind') call.kind = 'source';
    else if (mutation === 'name') call.name = 'other';
    else if (mutation === 'body') call.body = 0;
    else if (mutation === 'command') call.command = -1;
    else if (mutation === 'args') call.args = [1];
    else if (mutation === 'count') call.argumentCount++;
    else call.locals = {};
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /Invalid durable shell snapshot/);
  } finally { await fs.destroy(); }
});

for (const debug of [false, true]) test(`errexit retains byte function names and arguments, debug=${debug}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const bytes = (text: string): number[] => [...new TextEncoder().encode(text)];
  const source = Uint8Array.from([
    ...bytes(`set -e; ${debug ? 'shopt -s extdebug;' : ''} trap 'printf "%s\\n" "${'${FUNCNAME[*]}'}" "${'${BASH_ARGV[*]}'}"' EXIT; function x`),
    255, ...bytes(' { ((0)); }; x'), 255, ...bytes(' arg'), 254,
  ]);
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1);
    assert.deepEqual([...execution.result.stdout], [...bytes('x'), 255, ...bytes('\narg'), 254, 10]);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

for (const body of ['unset -f f; ((0))', 'f(){ :; }; ((0))']) test(`errexit retains the original function identity after ${body}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = `set -e; trap 'printf "%s" "${'${FUNCNAME[*]}'}"' EXIT; f(){ ${body}; }; f`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'f'); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});
