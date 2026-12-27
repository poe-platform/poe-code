import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

test('tilde prefixes retain quoting, assignment positions and shell environment across every restore', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `HOME='/a b*'; PWD=/work; OLDPWD=/old;
record ~ ~/file x~ '~' ~"" ~\${empty} \${missing:-~} "\${missing:-~}";
x=~:~+:~-; record "$x" x=~:~+ ~:suffix ~0 ~+0 ~-0 ~000 ~+00 ~-00 ~named;
x="quoted":~; record "$x"; case '/a b*' in ~) record matched;; esac`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [
      ['/a b*', '/a b*/file', 'x~', '~', '~', '~', '/a b*', '~'],
      ['/a b*:/work:/old', 'x=/a b*:/work', '/a b*:suffix', '/work', '/work', '/work', '/work', '/work', '/work', '~named'],
      ['quoted:/a b*'], ['matched'],
    ]);
  } finally { await fs.destroy(); }
});

test('tilde expansion follows parameter assignment order and leaves unresolved prefixes literal', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  // Unlike a host shell, the sandbox has no OS account database to consult when HOME is unset.
  const source = `unset HOME; x=~:\${HOME:=new}:~; record "$x" ~; HOME=''; record ~ ~/suffix;
unset PWD OLDPWD; record ~+ ~- ~1 ~+1 ~-1; HOME=/home; record \${none:-~:~} "\${none:-~:~}"`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['~:new:new', 'new'], ['', '/suffix'], ['~+', '~-', '~1', '~+1', '~-1'], ['/home:~', '~:~']]);
  } finally { await fs.destroy(); }
});

test('tilde redirections and here-strings expand once while here-document bodies remain literal', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([
    { name: 'copy', execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = `HOME=/; copy <<<~ >~/out; copy <<EOF
~ \${none:-~}
EOF
copy <~/out`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), '/\n');
    assert.equal(new TextDecoder().decode(execution.result.stdout), '~ ~\n/\n');
  } finally { await fs.destroy(); }
});
