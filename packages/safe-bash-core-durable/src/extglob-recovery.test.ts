import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { mkdirFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

// Compact Bash recordings; reference commands never run in the test suite.
const cases = [
{
  "name": "empty replacement candidates",
  "source": "shopt -s extglob\nv=; printf \"<%s>\\n\" \"${v/?(a)/X}\" \"${v//?(a)/X}\" \"${v/*(a)/X}\" \"${v/@()/X}\" \"${v/!(a)/X}\" \"${v/#?(a)/X}\" \"${v/%?(a)/X}\"; v=abc; printf \"<%s>\\n\" \"${v/%?(z)/X}\"",
  "stdout": "<>\n<>\n<X>\n<>\n<>\n<>\n<X>\n<abcX>\n",
  "stderr": "",
  "status": 0
},
  {
    "name": "prefix and suffix removal",
    "source": "shopt -s extglob\nv=ababccc; printf \"<%s>\\n\" \"${v#?(ab)}\" \"${v##+(ab)}\" \"${v%+(c)}\" \"${v%%+(c)}\"",
    "stdout": "<ababccc>\n<ccc>\n<ababcc>\n<abab>\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "alternatives and nested repetition",
    "source": "shopt -s extglob\nv=abbac; printf \"<%s>\\n\" \"${v##+(a|b)}\" \"${v##+(@(a|b))}\"",
    "stdout": "<c>\n<c>\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "replacement leftmost longest",
    "source": "shopt -s extglob\nv=abbacabb; printf \"<%s>\\n\" \"${v/+(a|b)/X}\" \"${v//+(a|b)/X}\" \"${v/#+(a|b)/X}\" \"${v/%+(a|b)/X}\"",
    "stdout": "<Xcabb>\n<XcX>\n<Xcabb>\n<abbacX>\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "negative replacement and empty matches",
    "source": "shopt -s extglob\nv=abc; printf \"<%s>\\n\" \"${v/!(b)/X}\" \"${v//?(a)/X}\" \"${v//*(z)/X}\"",
    "stdout": "<X>\n<XXbXc>\n<XaXbXc>\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "case patterns",
    "source": "shopt -s extglob\nfor v in a ab abbb x; do case $v in a+(b)) printf \"many:%s\\n\" \"$v\";; @(a|x)) printf \"one:%s\\n\" \"$v\";; esac; done",
    "stdout": "one:a\nmany:ab\nmany:abbb\none:x\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "unquoted whitespace in groups",
    "source": "shopt -s extglob\ncase \"a b\" in @(a b|c)) printf yes;; *) printf no;; esac",
    "stdout": "yes",
    "stderr": "",
    "status": 0
  },
  {
    "name": "case conversion patterns",
    "source": "shopt -s extglob\nv=abcABC; printf \"<%s>\\n\" \"${v^^@(a|c)}\" \"${v,,@(A|C)}\"",
    "stdout": "<AbCABC>\n<abcaBc>\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "matching option sampled at execution",
    "source": "shopt -s extglob\nf() { case aa in +(a)) printf yes;; *) printf no;; esac; }; f; shopt -u extglob; f",
    "stdout": "yesno",
    "stderr": "",
    "status": 0
  },
  {
    "name": "dynamic pattern option",
    "source": "v=ababx; p=\"+(ab)\"; printf \"<%s>\\n\" \"${v##$p}\"; shopt -s extglob; printf \"<%s>\\n\" \"${v##$p}\"",
    "stdout": "<ababx>\n<x>\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "quoted operators stay literal",
    "source": "shopt -s extglob\nv=\"@(a|b)tail\"; printf \"<%s>\\n\" \"${v#\"@(a|b)\"}\"; case \"@(a|b)\" in \"@(a|b)\") printf literal;; esac",
    "stdout": "<tail>\nliteral",
    "stderr": "",
    "status": 0
  },
  {
    "name": "conditional matching remains enabled",
    "source": "shopt -u extglob; [[ abbb == a+(b) ]]; printf \"%s\\n\" \"$?\"",
    "stdout": "0\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "function and subshell option scope",
    "source": "shopt -s extglob\n(shopt -u extglob); v=aaa; printf \"<%s>\\n\" \"${v##+(a)}\"; f() { shopt -u extglob; }; f; printf \"<%s>\\n\" \"${v##+(a)}\"",
    "stdout": "<>\n<aaa>\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "replacement references to matched bytes",
    "source": "shopt -s extglob\nv=abbc; printf \"<%s>\\n\" \"${v/+(a|b)/<&>}\"",
    "stdout": "<<abb>c>\n",
    "stderr": "",
    "status": 0
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`extglob ${fixture.name} (restore=${restore})`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 1600 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(execution.invocations.size, 0);
  } finally { await fs.destroy(); }
});

const pathCases = {
  "files": [
    ".hidden",
    "a.txt",
    "b.txt",
    "c.txt",
    "ab.txt",
    "abab.txt",
    "literal*(x)",
    "foo.md",
    "dir/a.txt",
    "dir/b.md"
  ],
  "cases": [
    {
      "name": "pathname alternatives",
      "source": "shopt -s extglob\nprintf \"<%s>\\n\" @(a|b).txt !(a|b).txt +(ab).txt @(.hidden|a.txt) @(\"literal*(x)\"|b.txt)",
      "stdout": "<a.txt>\n<b.txt>\n<ab.txt>\n<abab.txt>\n<c.txt>\n<ab.txt>\n<abab.txt>\n<.hidden>\n<a.txt>\n<b.txt>\n<literal*(x)>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "nested path and no matches",
      "source": "shopt -s extglob nullglob\nprintf \"<%s>\\n\" dir/!(*.txt) @(@(a|b)|c).txt @(missing|absent)",
      "stdout": "<dir/b.md>\n<a.txt>\n<b.txt>\n<c.txt>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "dotglob matching",
      "source": "shopt -s extglob dotglob\nprintf \"<%s>\\n\" !(*.txt|dir|foo.md|literal*)",
      "stdout": "<.hidden>\n",
      "stderr": "",
      "status": 0
    }
  ]
};

test('extended pathname alternatives protect leading periods independently', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await mkdirFusePath(fs, '/work');
  for (const name of ['.hidden', '.other', 'a.hidden', 'a', 'b']) await writeFuseFile(fs, '/work/' + name, new Uint8Array());
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'shopt -s extglob\nrecord @(.hidden|*); record ?(a).hidden; record *(a).hidden; record !(a).hidden; record *@(a|.hidden); record @(!(a)|.hidden); record [.]hidden';
  let execution = new DurableExecution(source, { fs, commands, cwd: '/work' });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['.hidden', 'a', 'a.hidden', 'b'], ['.hidden', 'a.hidden'], ['.hidden', 'a.hidden'], ['!(a).hidden'], ['a', 'a.hidden'], ['.hidden', 'a.hidden', 'b'], ['[.]hidden']]);
  } finally { await fs.destroy(); }
});

test('extended pathname selection survives a signal disabling the option', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await mkdirFusePath(fs, '/work');
  for (const name of ['a', 'b', 'c']) await writeFuseFile(fs, '/work/' + name, new Uint8Array());
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'trap "shopt -u extglob" USR1; shopt -s extglob\nrecord @(a|b); shopt -q extglob';
  let execution = new DurableExecution(source, { fs, commands, cwd: '/work' });
  let sent = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!sent && event.kind === 'glob-enter') { execution.deliverSignal('USR1'); sent = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(sent, true);
    assert.deepEqual(rows, [['a', 'b']]); assert.equal(execution.result.exitCode, 1);
  } finally { await fs.destroy(); }
});

test('extended pathname branches admit explicit dot entries when globskipdots is disabled', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await mkdirFusePath(fs, '/work');
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'shopt -s extglob; shopt -u globskipdots\nrecord @(.|..); shopt -s dotglob; record @(.|..); record !(anything)';
  let execution = new DurableExecution(source, { fs, commands, cwd: '/work' });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['.', '..'], ['.', '..'], ['!(anything)']]);
  } finally { await fs.destroy(); }
});

test('streamed source and eval retain extended-pattern parsing across restoration', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const body = 'shopt -s extglob\ncase aaa in +(a)) record source;; esac\n';
  const commands = new CommandRegistry([
    createPrintfCommand(),
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `source <(printf "%s" '${body}'); eval "case bbb in +(b)) record eval;; esac"`;
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 3 } });
  try {
    for (let count = 0; count < 700 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['source'], ['eval']]);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('extended syntax is selected per input unit and retains syntax and work limits', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  try {
    assert.throws(() => new DurableExecution('shopt -s extglob; : @(a|b)', { fs, commands }), SyntaxError);
    const source = 'shopt -s extglob\ncase a in ' + '@('.repeat(20) + 'a' + ')'.repeat(20) + ') :;; esac';
    await assert.rejects(new DurableExecution(source, { fs, commands, limits: { maxSyntaxDepth: 10 } }).run(), /Syntax depth limit/);
    const patternSource = 'shopt -s extglob\nv=aaaaaaaaaaaaaaaa; : "${v//+(@(a|aa))/X}"';
    let execution = new DurableExecution(patternSource, { fs, commands, limits: { maxPatternSteps: 400 } });
    await assert.rejects(async () => {
      for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        execution = DurableExecution.restore(patternSource, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, limits: { maxPatternSteps: 100000 }, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      }
    }, /Pattern work limit/);
  } finally { await fs.destroy(); }
});

test('extended glob checkpoints validate retained parsing and matching flags', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'shopt -s extglob\n: @(a|b)';
  let execution = new DurableExecution(source, { fs, commands });
  let checked = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      const snapshot = execution.snapshot();
      if (event.kind === 'glob-enter') {
        checked = true;
        for (const edit of ['environment', 'source', 'glob', 'version']) {
          const candidate = JSON.parse(snapshot);
          if (edit === 'environment') candidate.extglob = 1;
          else if (edit === 'source') candidate.sources[0].extglob = false;
          else if (edit === 'glob') candidate.frames.at(-1).extglob = null;
          else candidate.version = 153;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(candidate), { fs, commands }), TypeError, edit);
        }
      }
      execution = DurableExecution.restore(source, snapshot, { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(checked, true); assert.equal(execution.executionState, 'finished');
  } finally { await fs.destroy(); }
});

for (const fixture of pathCases.cases) for (const restore of [false, true]) test(`extglob ${fixture.name} (restore=${restore})`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  await mkdirFusePath(fs, '/work'); await mkdirFusePath(fs, '/work/dir');
  for (const file of pathCases.files) await writeFuseFile(fs, '/work/' + file, new Uint8Array());
  let execution = new DurableExecution(fixture.source, { fs, commands, cwd: '/work', env: { LC_ALL: 'C' } });
  try {
    for (let count = 0; count < 1600 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});
