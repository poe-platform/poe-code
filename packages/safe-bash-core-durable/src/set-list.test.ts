import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

test('bare set lists initialized bindings then functions and preserves its positional arguments', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `set -- one two; declare unset; declare -a unassigned; a=one; b='space value'; bytes=$'\\377'; empty=; items=([2]=two); f() { :; }; f=value; set`;
  let execution = new DurableExecution(source, { fs, commands, env: { 'bad-name': 'hidden' } });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(JSON.parse(execution.snapshot()).positional, ['one', 'two']);
    assert.equal(new TextDecoder().decode(execution.result.stdout), "BASHPID=2\nBASH_ARGC=([0]=\"2\")\nBASH_ARGV=([0]=\"two\" [1]=\"one\")\nBASH_ARGV0=safe-bash-core-durable\nBASH_COMMAND=set\nBASH_LINENO=()\nBASH_SOURCE=()\nBASH_SUBSHELL=0\nLINENO=1\nOPTERR=1\nOPTIND=1\nPIPESTATUS=([0]=\"0\")\nPPID=1\nSECONDS=0\na=one\nb='space value'\nbytes=$'\\377'\nempty=\nf=value\nitems=([2]=\"two\")\nf () \n{ \n    :\n}\n");
  } finally { await fs.destroy(); }
});

test('bare set ignores temporary prefixes while function scopes retain their visible local bindings', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const fixtures = [
    { source: 'set', output: "BASHPID=2\nBASH_ARGC=([0]=\"0\")\nBASH_ARGV=()\nBASH_ARGV0=safe-bash-core-durable\nBASH_COMMAND=set\nBASH_LINENO=()\nBASH_SOURCE=()\nBASH_SUBSHELL=0\nLINENO=1\nOPTERR=1\nOPTIND=1\nPPID=1\nSECONDS=0\n" },
    { source: 'x=one; set >&-', output: '', status: 1 },
    { source: 'x=outer; x=temporary y=temporary set; declare -p x', output: 'BASHPID=2\nBASH_ARGC=([0]=\"0\")\nBASH_ARGV=()\nBASH_ARGV0=safe-bash-core-durable\nBASH_COMMAND=\'x=temporary y=temporary set\'\nBASH_LINENO=()\nBASH_SOURCE=()\nBASH_SUBSHELL=0\nLINENO=1\nOPTERR=1\nOPTIND=1\nPIPESTATUS=([0]=\"0\")\nPPID=1\nSECONDS=0\nx=outer\ndeclare -- x="outer"\n' },
    { source: 'x=temporary set; declare -p x', output: "BASHPID=2\nBASH_ARGC=([0]=\"0\")\nBASH_ARGV=()\nBASH_ARGV0=safe-bash-core-durable\nBASH_COMMAND=\'x=temporary set\'\nBASH_LINENO=()\nBASH_SOURCE=()\nBASH_SUBSHELL=0\nLINENO=1\nOPTERR=1\nOPTIND=1\nPPID=1\nSECONDS=0\n", status: 1 },
    { source: 'f() { local x=local; unset -f f; x=temporary set; }; x=outer; f; set', output: 'BASHPID=2\nBASH_ARGC=()\nBASH_ARGV=()\nBASH_ARGV0=safe-bash-core-durable\nBASH_COMMAND=\'x=temporary set\'\nBASH_LINENO=([0]="1")\nBASH_SOURCE=([0]="environment")\nBASH_SUBSHELL=0\nFUNCNAME=([0]="f")\nLINENO=1\nOPTERR=1\nOPTIND=1\nPIPESTATUS=([0]=\"0\")\nPPID=1\nSECONDS=0\nx=local\nBASHPID=2\nBASH_ARGC=([0]=\"0\")\nBASH_ARGV=()\nBASH_ARGV0=safe-bash-core-durable\nBASH_COMMAND=set\nBASH_LINENO=()\nBASH_SOURCE=()\nBASH_SUBSHELL=0\nLINENO=1\nOPTERR=1\nOPTIND=1\nPIPESTATUS=([0]=\"0\")\nPPID=1\nSECONDS=0\nx=outer\n' },
    { source: 'x=outer; (x=child; set); set', output: 'BASHPID=3\nBASH_ARGC=([0]=\"0\")\nBASH_ARGV=()\nBASH_ARGV0=safe-bash-core-durable\nBASH_COMMAND=set\nBASH_LINENO=()\nBASH_SOURCE=()\nBASH_SUBSHELL=1\nLINENO=1\nOPTERR=1\nOPTIND=1\nPIPESTATUS=([0]=\"0\")\nPPID=1\nSECONDS=0\nx=child\nBASHPID=2\nBASH_ARGC=([0]=\"0\")\nBASH_ARGV=()\nBASH_ARGV0=safe-bash-core-durable\nBASH_COMMAND=set\nBASH_LINENO=()\nBASH_SOURCE=()\nBASH_SUBSHELL=0\nLINENO=1\nOPTERR=1\nOPTIND=1\nPIPESTATUS=([0]=\"0\")\nPPID=1\nSECONDS=0\nx=outer\n' },
    { source: 'x=outer; eval "x=temporary set"; set', output: 'BASHPID=2\nBASH_ARGC=([0]=\"0\")\nBASH_ARGV=()\nBASH_ARGV0=safe-bash-core-durable\nBASH_COMMAND=\'x=temporary set\'\nBASH_LINENO=()\nBASH_SOURCE=()\nBASH_SUBSHELL=0\nLINENO=1\nOPTERR=1\nOPTIND=1\nPIPESTATUS=([0]=\"0\")\nPPID=1\nSECONDS=0\nx=outer\nBASHPID=2\nBASH_ARGC=([0]=\"0\")\nBASH_ARGV=()\nBASH_ARGV0=safe-bash-core-durable\nBASH_COMMAND=set\nBASH_LINENO=()\nBASH_SOURCE=()\nBASH_SUBSHELL=0\nLINENO=1\nOPTERR=1\nOPTIND=1\nPIPESTATUS=([0]=\"0\")\nPPID=1\nSECONDS=0\nx=outer\n' },
  ];
  try {
    for (const fixture of fixtures) {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status ?? 0);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output, fixture.source);
    }
  } finally { await fs.destroy(); }
});

test('bare set uses temporary locale prefixes for quoting while printing original bindings', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const fixtures = [
    { source: 'x=é; LC_ALL=C x=temporary set', output: "BASHPID=2\nBASH_ARGC=([0]=\"0\")\nBASH_ARGV=()\nBASH_ARGV0=safe-bash-core-durable\nBASH_COMMAND='LC_ALL=C x=temporary set'\nBASH_LINENO=()\nBASH_SOURCE=()\nBASH_SUBSHELL=0\nLINENO=1\nOPTERR=1\nOPTIND=1\nPIPESTATUS=([0]=\"0\")\nPPID=1\nSECONDS=0\nx=$'\\303\\251'\n" },
    { source: 'x=é; LC_CTYPE=C set', output: "BASHPID=2\nBASH_ARGC=([0]=\"0\")\nBASH_ARGV=()\nBASH_ARGV0=safe-bash-core-durable\nBASH_COMMAND='LC_CTYPE=C set'\nBASH_LINENO=()\nBASH_SOURCE=()\nBASH_SUBSHELL=0\nLINENO=1\nOPTERR=1\nOPTIND=1\nPIPESTATUS=([0]=\"0\")\nPPID=1\nSECONDS=0\nx=$'\\303\\251'\n" },
    { source: 'x=é; LANG=C set', output: "BASHPID=2\nBASH_ARGC=([0]=\"0\")\nBASH_ARGV=()\nBASH_ARGV0=safe-bash-core-durable\nBASH_COMMAND='LANG=C set'\nBASH_LINENO=()\nBASH_SOURCE=()\nBASH_SUBSHELL=0\nLINENO=1\nOPTERR=1\nOPTIND=1\nPIPESTATUS=([0]=\"0\")\nPPID=1\nSECONDS=0\nx=$'\\303\\251'\n" },
    { source: 'LC_ALL=C; x=é; LC_ALL=C.UTF-8 set', output: 'BASHPID=2\nBASH_ARGC=([0]=\"0\")\nBASH_ARGV=()\nBASH_ARGV0=safe-bash-core-durable\nBASH_COMMAND=\'LC_ALL=C.UTF-8 set\'\nBASH_LINENO=()\nBASH_SOURCE=()\nBASH_SUBSHELL=0\nLC_ALL=C\nLINENO=1\nOPTERR=1\nOPTIND=1\nPIPESTATUS=([0]=\"0\")\nPPID=1\nSECONDS=0\nx=é\n' },
  ];
  try {
    for (const fixture of fixtures) {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output, fixture.source);
    }
  } finally { await fs.destroy(); }
});

test('bare set output survives retained redirects, bounded pipes and early reader closure', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `x=one; y=two; set >/bindings; set | while IFS= read -r line; do declare -p line; done; set -o pipefail; set | read -n 1 byte`;
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 3 } });
  try {
    for (let count = 0; count < 1300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 141);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/bindings')), "BASHPID=2\nBASH_ARGC=([0]=\"0\")\nBASH_ARGV=()\nBASH_ARGV0=safe-bash-core-durable\nBASH_COMMAND='set > /bindings'\nBASH_LINENO=()\nBASH_SOURCE=()\nBASH_SUBSHELL=0\nLINENO=1\nOPTERR=1\nOPTIND=1\nPIPESTATUS=([0]=\"0\")\nPPID=1\nSECONDS=0\nx=one\ny=two\n");
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -- line="BASHPID=3"\ndeclare -- line="BASH_ARGC=([0]=\\"0\\")"\ndeclare -- line="BASH_ARGV=()"\ndeclare -- line="BASH_ARGV0=safe-bash-core-durable"\ndeclare -- line="BASH_COMMAND=set"\ndeclare -- line="BASH_LINENO=()"\ndeclare -- line="BASH_SOURCE=()"\ndeclare -- line="BASH_SUBSHELL=1"\ndeclare -- line="LINENO=1"\ndeclare -- line="OPTERR=1"\ndeclare -- line="OPTIND=1"\ndeclare -- line="PIPESTATUS=([0]=\\"0\\")"\ndeclare -- line="PPID=1"\ndeclare -- line="SECONDS=0"\ndeclare -- line="x=one"\ndeclare -- line="y=two"\n');
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('set listing checkpoints reject operands and forged local modes and retain signal changes', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `x=before; trap 'x=after' USR1; set`;
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-declaration-list' && !signalled) {
        const checkpoint = execution.snapshot();
        for (const mutation of ['args', 'local', 'format', 'version']) {
          const state = JSON.parse(checkpoint), frame = state.frames.at(-1);
          if (mutation === 'args') frame.args.push('-p');
          if (mutation === 'local') frame.local = true;
          if (mutation === 'format') frame.names[0].format = 'declaration';
          if (mutation === 'version') state.version = 75;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
        }
        execution.deliverSignal('USR1'); signalled = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true);
    assert.equal(new TextDecoder().decode(execution.result.stdout), "BASHPID=2\nBASH_ARGC=([0]=\"0\")\nBASH_ARGV=()\nBASH_ARGV0=safe-bash-core-durable\nBASH_COMMAND=set\nBASH_LINENO=()\nBASH_SOURCE=()\nBASH_SUBSHELL=0\nLINENO=1\nOPTERR=1\nOPTIND=1\nPIPESTATUS=([0]=\"0\")\nPPID=1\nSECONDS=0\nx=after\n");
  } finally { await fs.destroy(); }
});
