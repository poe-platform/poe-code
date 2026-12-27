import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('modified positional vectors use assignment joins without changing ordinary at expansion', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `set -- abc def ghi; IFS=:; a="\${@^^}"; b=\${@^^}; c="\${@/a/X}"; d="\${@#?}"; e="\${@:1:2}";
ref=@; f="\${!ref^^}"; g="\${!ref#?}"; pre_a=1; pre_b=2; h="\${!pre_@}"; record "$a" "$b" "$c" "$d" "$e" "$f" "$g" "$h";
IFS=; a="\${@^^}"; b="$@"; c="\${*^^}"; record "$a" "$b" "$c"`;
  let checked = false;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'parameter-enter' && !checked) {
        const invalid = JSON.parse(execution.snapshot());
        invalid.frames.findLast((frame: { kind: string }) => frame.kind === 'word').mode = 'scalar';
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /snapshot/i);
        checked = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(checked, true);
    assert.deepEqual(rows, [['ABC:DEF:GHI', 'ABC DEF GHI', 'Xbc:def:ghi', 'bc:ef:hi', 'abc:def', 'ABC:DEF:GHI', 'bc ef hi', 'pre_a:pre_b'],
      ['ABC DEF GHI', 'abc def ghi', 'ABCDEFGHI']]);
  } finally { await fs.destroy(); }
});

test('assignment alternatives and here-strings retain distinct joins from documents and case subjects', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'input', execute: async context => {
      let value = '';
      const decoder = new TextDecoder();
      for await (const chunk of context.stdin) value += decoder.decode(chunk, { stream: true });
      rows.push([value + decoder.decode()]); return { exitCode: 0 };
    } },
  ]);
  const source = `set -- a b c; IFS=:; record "\${missing:=\${@^^}}" "$missing"; assigned="\${absent:-\${@^^}}"; record "$assigned";
input <<<"\${@^^}"; input <<EOF
\${@^^}
EOF
case "\${@^^}" in 'A B C') record case;; esac; value=x; record "\${value/x/\${@^^}}"`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['A:B:C', 'A:B:C'], ['A:B:C'], ['A:B:C\n'], ['A B C\n'], ['case'], ['A B C']]);
  } finally { await fs.destroy(); }
});
