import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { getCommandArguments, mkdirFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

const fixtures = [
  {"source": "shopt -s nullglob; record unmatched* \"unmatched*\" before no* after", "rows": [["unmatched*", "before", "after"]], "status": 0, "stderr": ""},
  {"source": "shopt -s nullglob; set -- before missing* after; record \"$#\" \"$@\"", "rows": [["2", "before", "after"]], "status": 0, "stderr": ""},
  {"source": "shopt -s dotglob; record * [.]hidden .*", "rows": [[".hidden", ".hidden-dir", "A.TXT", "b.txt", "dir", "other", ".hidden", ".hidden", ".hidden-dir"]], "status": 0, "stderr": ""},
  {"source": "shopt -s nocaseglob; record *.txt DIR/* dIR/f* DIR/Foo.TXT", "rows": [["A.TXT", "b.txt", "DIR/*", "dIR/f*", "DIR/Foo.TXT"]], "status": 0, "stderr": ""},
  {"source": "shopt -s nocaseglob; record D*/foo.txt D*/Foo.TXT d*/fOO.*", "rows": [["D*/foo.txt", "dir/Foo.TXT", "dir/Foo.TXT"]], "status": 0, "stderr": ""},
  {"source": "shopt -s dotglob nocaseglob; record */*.txt */*", "rows": [[".hidden-dir/Item.txt", "dir/Foo.TXT", "other/a.txt", ".hidden-dir/Item.txt", "dir/.secret", "dir/Foo.TXT", "other/a.txt"]], "status": 0, "stderr": ""},
  {"source": "shopt -s nullglob; x=missing*; record $x \"$x\"; for x in missing*; do record wrong; done", "rows": [["missing*"]], "status": 0, "stderr": ""},
  {"source": "shopt -s nullglob; record before; : >missing*; record \"$?\" after", "rows": [["before"], ["1", "after"]], "status": 0, "stderr": "bash: line 1: missing*: ambiguous redirect\n"},
  {"source": "shopt -s nocaseglob; record [[:upper:]].txt [A-Z].txt", "rows": [["A.TXT", "A.TXT", "b.txt"]], "status": 0, "stderr": ""},
  {"source": "shopt -u globskipdots; record .* .? .?? [.] [.]hidden", "rows": [[".", "..", ".hidden", ".hidden-dir", "..", ".??", "[.]", "[.]hidden"]], "status": 0, "stderr": ""},
  {"source": "shopt -u globskipdots; shopt -s dotglob; record * .* [.] [.]? [.]hidden", "rows": [[".hidden", ".hidden-dir", "A.TXT", "b.txt", "dir", "other", ".", "..", ".hidden", ".hidden-dir", "[.]", "[.]?", ".hidden"]], "status": 0, "stderr": ""},
  {"source": "shopt -u globskipdots; record .*/ .?/ .??/", "rows": [["../", "./", ".hidden-dir/", "../", ".??/"]], "status": 0, "stderr": ""},
  {"source": "shopt -u globskipdots; record \\.*", "rows": [[".", "..", ".hidden", ".hidden-dir"]], "status": 0, "stderr": ""},
  {"source": "shopt -u globskipdots; record . ..; shopt -s globskipdots; record .*", "rows": [[".", ".."], [".hidden", ".hidden-dir"]], "status": 0, "stderr": ""},
  {"source": "shopt -u globskipdots; record missing/.*", "rows": [["missing/.*"]], "status": 0, "stderr": ""},

];
for (const fixture of fixtures) test('pathname options restore recorded expansion: ' + fixture.source, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await mkdirFusePath(fs, '/fixture');
  for (const directory of ['/dir', '/.hidden-dir', '/other']) await mkdirFusePath(fs, '/fixture' + directory);
  for (const path of ['/A.TXT', '/b.txt', '/.hidden', '/dir/Foo.TXT', '/dir/.secret', '/.hidden-dir/Item.txt', '/other/a.txt']) await writeFuseFile(fs, '/fixture' + path, new Uint8Array());
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(fixture.source, { fs, commands, cwd: '/fixture', env: { LC_ALL: 'C' } });
  try {
    for (let count = 0; count < 1200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.deepEqual(rows, fixture.rows);
    if (fixture.stderr) assert.ok(new TextDecoder().decode(execution.result.stderr).includes('ambiguous redirect'));
    else assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('a glob retains its selected options across signal changes while later words use the new settings', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  for (const name of ['A.TXT', 'b.txt', '.hidden']) await writeFuseFile(fs, '/' + name, new Uint8Array());
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `trap 'shopt -s dotglob nocaseglob nullglob' USR1; record *; record *.txt; record absent*`;
  let execution = new DurableExecution(source, { fs, commands }), changed = false, reads = 0;
  const original = fs.readdir.bind(fs);
  fs.readdir = async (...args) => { if (args[3] > 0) reads++; return original(...args); };
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!changed && event.kind === 'after-glob-directory') { changed = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(reads, 3);
    assert.deepEqual(rows, [['A.TXT', 'b.txt', 'dev'], ['A.TXT', 'b.txt'], []]);
  } finally { await fs.destroy(); }
});

test('pathname options retain raw filenames, substitution effects and empty command words', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const names = [[65, 255], [46, 65, 255]];
  for (let index = 0; index < names.length; index++) await writeFuseFile(fs, '/' + index, new Uint8Array());
  const original = fs.readdir.bind(fs);
  fs.readdir = async (...args) => {
    const page = await original(...args);
    return { ...page, entries: page.entries.map(entry => ({ ...entry, name: Uint8Array.from(names[Number(new TextDecoder().decode(entry.name))]!) })) };
  };
  let calls = 0;
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 }; } },
    { name: 'emit', execute: async context => { calls++; await context.stdout.write(new TextEncoder().encode('absent')); return { exitCode: 0 }; } },
  ]);
  const source = 'shopt -s nullglob nocaseglob; record a*; record $(emit)*; absent*; shopt -s dotglob; record *';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(calls, 1);
    assert.deepEqual(rows, [[[65, 255]], [], [[46, 65, 255], [65, 255], [100, 101, 118]]]);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('pathname option snapshots validate both shell and selected traversal settings', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'shopt -s nullglob dotglob nocaseglob; : *';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    while ((await execution.step()).kind !== 'glob-enter') { /* Select options before reading the directory. */ }
    const snapshot = execution.snapshot();
    for (const name of ['nullglob', 'dotglob', 'nocaseglob', 'globskipdots'] as const) {
      for (const scope of ['shell', 'glob']) {
        const state = JSON.parse(snapshot) as Snapshot;
        if (scope === 'shell') state[name] = null as unknown as boolean;
        else { const frame = state.frames.at(-1)!; if (frame.kind === 'glob') delete (frame as Partial<typeof frame>)[name]; }
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid durable shell snapshot/);
      }
    }
  } finally { await fs.destroy(); }
});

test('pathname options follow shell scopes and noglob bypasses all three settings', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await writeFuseFile(fs, '/A.TXT', new Uint8Array()); await writeFuseFile(fs, '/.hidden', new Uint8Array());
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `shopt -s nullglob dotglob nocaseglob;
    (shopt -u nullglob dotglob nocaseglob; record *.txt no*);
    { shopt -u dotglob; record *; } | :;
    record *; record *.txt no*; set -f; record * no*`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 700 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['*.txt', 'no*'], ['A.TXT', 'dev'], ['.hidden', 'A.TXT', 'dev'], ['A.TXT'], ['*', 'no*']]);
  } finally { await fs.destroy(); }
});

test('implicit dot entries stay bound to successful directory reads across recovery', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'shopt -u globskipdots; record missing/.*; record missing/.*';
  let execution = new DurableExecution(source, { fs, commands }), created = false;
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!created && event.kind === 'after-glob-directory') { created = true; await mkdirFusePath(fs, '/missing'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(created);
    assert.deepEqual(rows, [['missing/.*'], ['missing/.', 'missing/..']]);
  } finally { await fs.destroy(); }
});

test('globskipdots is captured before a signal changes the shell option', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await writeFuseFile(fs, '/.hidden', new Uint8Array());
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `trap 'shopt -s globskipdots' USR1; shopt -u globskipdots; record .*; record .*`;
  let execution = new DurableExecution(source, { fs, commands }), signaled = false;
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signaled && event.kind === 'after-glob-directory') { signaled = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['.', '..', '.hidden'], ['.hidden']]);
  } finally { await fs.destroy(); }
});
