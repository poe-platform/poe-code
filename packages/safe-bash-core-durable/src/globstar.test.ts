import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { getCommandArguments, mkdirFusePath, symlinkFusePath, writeFuseFile } from 'safe-bash-contracts';
import type { Snapshot } from './machine.js';
import { CommandRegistry, DurableExecution } from './index.js';

const fixtures = [
  {"source": "shopt -s globstar; record **", "status": 0, "stdout": "<dangling><dir><dir/a.txt><dir/other><dir/sub><dir/sub/b.txt><dir/sub/cycle><dir/sub/deep><dir/sub/deep/c.txt><empty><filelink><link><root.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record **/*", "status": 0, "stdout": "<dangling><dir><dir/a.txt><dir/other><dir/sub><dir/sub/b.txt><dir/sub/cycle><dir/sub/deep><dir/sub/deep/c.txt><empty><filelink><link><root.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record **/*.txt", "status": 0, "stdout": "<dir/a.txt><dir/sub/b.txt><dir/sub/deep/c.txt><root.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record **/**", "status": 0, "stdout": "<dangling><dir><dir/a.txt><dir/other><dir/sub><dir/sub/b.txt><dir/sub/cycle><dir/sub/deep><dir/sub/deep/c.txt><empty><filelink><link><root.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record **/**/a.txt", "status": 0, "stdout": "<dir/a.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record **/", "status": 0, "stdout": "<dir/><dir/other/><dir/sub/><dir/sub/cycle/><dir/sub/deep/><empty/><link/>", "stderr": ""},
  {"source": "shopt -s globstar; record **/**/", "status": 0, "stdout": "<dir/><dir/other/><dir/sub/><dir/sub/cycle/><dir/sub/deep/><empty/><link/>", "stderr": ""},
  {"source": "shopt -s globstar; record **/.*", "status": 0, "stdout": "<.hidden><.top><dir/.secret>", "stderr": ""},
  {"source": "shopt -s globstar; record ***", "status": 0, "stdout": "<dangling><dir><empty><filelink><link><root.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record ****/*.txt", "status": 0, "stdout": "<dir/a.txt><link/a.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record link/**/*.txt", "status": 0, "stdout": "<link/a.txt><link/sub/b.txt><link/sub/cycle/root.txt><link/sub/deep/c.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record **/link/*.txt", "status": 0, "stdout": "<link/a.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record **/cycle/*.txt", "status": 0, "stdout": "<dir/sub/cycle/root.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record **/missing/**", "status": 0, "stdout": "<**/missing/**>", "stderr": ""},
  {"source": "shopt -s globstar; record \"**\"/*", "status": 0, "stdout": "<**/*>", "stderr": ""},
  {"source": "shopt -s globstar; shopt -s dotglob; record **", "status": 0, "stdout": "<.hidden><.hidden/h.txt><.hidden/nested><.top><dangling><dir><dir/.secret><dir/a.txt><dir/other><dir/sub><dir/sub/b.txt><dir/sub/cycle><dir/sub/deep><dir/sub/deep/c.txt><empty><filelink><link><root.txt>", "stderr": ""},
  {"source": "shopt -s globstar; shopt -u globskipdots; record ** **/", "status": 0, "stdout": "<dangling><dir><dir/a.txt><dir/other><dir/sub><dir/sub/b.txt><dir/sub/cycle><dir/sub/deep><dir/sub/deep/c.txt><empty><filelink><link><root.txt><dir/><dir/other/><dir/sub/><dir/sub/cycle/><dir/sub/deep/><empty/><link/>", "stderr": ""},
  {"source": "shopt -s globstar; shopt -s dotglob; shopt -u globskipdots; record **/.*", "status": 0, "stdout": "<.><..><.hidden><.hidden/.><.hidden/..><.hidden/nested/.><.hidden/nested/..><.top><dir/.><dir/..><dir/.secret><dir/other/.><dir/other/..><dir/sub/.><dir/sub/..><dir/sub/deep/.><dir/sub/deep/..><empty/.><empty/..>", "stderr": ""},
  {"source": "shopt -s globstar; record ./**", "status": 0, "stdout": "<./><./dangling><./dir><./dir/a.txt><./dir/other><./dir/sub><./dir/sub/b.txt><./dir/sub/cycle><./dir/sub/deep><./dir/sub/deep/c.txt><./empty><./filelink><./link><./root.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record **/root.txt **/.top", "status": 0, "stdout": "<root.txt><.top>", "stderr": ""},
  {"source": "shopt -s globstar; record dir/**/sub/**/b.txt", "status": 0, "stdout": "<dir/sub/b.txt>", "stderr": ""},
  {"source": "shopt -s globstar; shopt -s nullglob; record missing/**", "status": 0, "stdout": "<>", "stderr": ""},
  {"source": "shopt -s globstar; shopt -s failglob; record missing/**", "status": 1, "stdout": "", "stderr": "bash: line 1: no match: missing/**\n"},
  {"source": "shopt -s globstar; record dir/**/*.txt", "status": 0, "stdout": "<dir/a.txt><dir/sub/b.txt><dir/sub/cycle/root.txt><dir/sub/deep/c.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record dir/**", "status": 0, "stdout": "<dir/><dir/a.txt><dir/other><dir/sub><dir/sub/b.txt><dir/sub/cycle><dir/sub/deep><dir/sub/deep/c.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record dir/**/", "status": 0, "stdout": "<dir/><dir/other/><dir/sub/><dir/sub/cycle/><dir/sub/deep/>", "stderr": ""},
  {"source": "shopt -s globstar; record dir/**/*", "status": 0, "stdout": "<dir/a.txt><dir/other><dir/sub><dir/sub/b.txt><dir/sub/cycle><dir/sub/cycle/dangling><dir/sub/cycle/dir><dir/sub/cycle/empty><dir/sub/cycle/filelink><dir/sub/cycle/link><dir/sub/cycle/root.txt><dir/sub/deep><dir/sub/deep/c.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record dir/**/cycle/*.txt", "status": 0, "stdout": "<dir/sub/cycle/root.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record **/**/**", "status": 0, "stdout": "<dangling><dir><dir/a.txt><dir/other><dir/sub><dir/sub/b.txt><dir/sub/cycle><dir/sub/deep><dir/sub/deep/c.txt><empty><filelink><link><root.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record dir/**/**", "status": 0, "stdout": "<dir><dir/a.txt><dir/other><dir/sub><dir/sub/b.txt><dir/sub/cycle><dir/sub/deep><dir/sub/deep/c.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record dir/**/**/b.txt", "status": 0, "stdout": "<dir/sub/b.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record empty/**", "status": 0, "stdout": "<empty/>", "stderr": ""},
  {"source": "shopt -s globstar; record empty/**/", "status": 0, "stdout": "<empty/>", "stderr": ""},
  {"source": "shopt -s globstar; record **/empty/**", "status": 0, "stdout": "<empty>", "stderr": ""},
  {"source": "shopt -s globstar; record **//*.txt", "status": 0, "stdout": "<dir/a.txt><dir/sub/b.txt><dir/sub/cycle/root.txt><dir/sub/deep/c.txt><link/a.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record **/link/**", "status": 0, "stdout": "<link><link/a.txt><link/other><link/sub><link/sub/b.txt><link/sub/cycle><link/sub/deep><link/sub/deep/c.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record link/**", "status": 0, "stdout": "<link/><link/a.txt><link/other><link/sub><link/sub/b.txt><link/sub/cycle><link/sub/deep><link/sub/deep/c.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record link/**/", "status": 0, "stdout": "<link/><link/other/><link/sub/><link/sub/cycle/><link/sub/deep/>", "stderr": ""},
  {"source": "shopt -s globstar; record link/**/*", "status": 0, "stdout": "<link/a.txt><link/other><link/sub><link/sub/b.txt><link/sub/cycle><link/sub/cycle/dangling><link/sub/cycle/dir><link/sub/cycle/empty><link/sub/cycle/filelink><link/sub/cycle/link><link/sub/cycle/root.txt><link/sub/deep><link/sub/deep/c.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record link/**/cycle/**", "status": 0, "stdout": "<link/sub/cycle><link/sub/cycle/dangling><link/sub/cycle/dir><link/sub/cycle/dir/a.txt><link/sub/cycle/dir/other><link/sub/cycle/dir/sub><link/sub/cycle/dir/sub/b.txt><link/sub/cycle/dir/sub/cycle><link/sub/cycle/dir/sub/deep><link/sub/cycle/dir/sub/deep/c.txt><link/sub/cycle/empty><link/sub/cycle/filelink><link/sub/cycle/link><link/sub/cycle/root.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record **/sub/**/*.txt", "status": 0, "stdout": "<dir/sub/b.txt><dir/sub/cycle/root.txt><dir/sub/deep/c.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record dir/sub/**/*.txt", "status": 0, "stdout": "<dir/sub/b.txt><dir/sub/cycle/root.txt><dir/sub/deep/c.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record **/../root.txt", "status": 0, "stdout": "<dir/../root.txt><empty/../root.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record **/./*.txt", "status": 0, "stdout": "<./root.txt><dir/./a.txt><dir/sub/./b.txt><dir/sub/deep/./c.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record */**/*.txt", "status": 0, "stdout": "<dir/a.txt><dir/sub/b.txt><dir/sub/cycle/root.txt><dir/sub/deep/c.txt><link/a.txt><link/sub/b.txt><link/sub/cycle/root.txt><link/sub/deep/c.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record d*/**", "status": 0, "stdout": "<dir><dir/a.txt><dir/other><dir/sub><dir/sub/b.txt><dir/sub/cycle><dir/sub/deep><dir/sub/deep/c.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record d*/**/", "status": 0, "stdout": "<dir/><dir/other/><dir/sub/><dir/sub/cycle/><dir/sub/deep/>", "stderr": ""},
  {"source": "shopt -s globstar; record d*/**/*.txt", "status": 0, "stdout": "<dir/a.txt><dir/sub/b.txt><dir/sub/cycle/root.txt><dir/sub/deep/c.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record d*/**/**", "status": 0, "stdout": "<dir><dir/a.txt><dir/other><dir/sub><dir/sub/b.txt><dir/sub/cycle><dir/sub/deep><dir/sub/deep/c.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record ./**/*.txt", "status": 0, "stdout": "<./dir/a.txt><./dir/sub/b.txt><./dir/sub/cycle/root.txt><./dir/sub/deep/c.txt><./link/a.txt><./root.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record ./**/*", "status": 0, "stdout": "<./dangling><./dir><./dir/a.txt><./dir/other><./dir/sub><./dir/sub/b.txt><./dir/sub/cycle><./dir/sub/cycle/dangling><./dir/sub/cycle/dir><./dir/sub/cycle/empty><./dir/sub/cycle/filelink><./dir/sub/cycle/link><./dir/sub/cycle/root.txt><./dir/sub/deep><./dir/sub/deep/c.txt><./empty><./filelink><./link><./link/a.txt><./link/other><./link/sub><./root.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record ./**/**", "status": 0, "stdout": "<.><./dangling><./dir><./dir/a.txt><./dir/other><./dir/sub><./dir/sub/b.txt><./dir/sub/cycle><./dir/sub/deep><./dir/sub/deep/c.txt><./empty><./filelink><./link><./root.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record ./**/**/", "status": 0, "stdout": "<./><./dir/><./dir/other/><./dir/sub/><./dir/sub/cycle/><./dir/sub/deep/><./empty/><./link/>", "stderr": ""},
  {"source": "shopt -s globstar; record dir//**", "status": 0, "stdout": "<dir//><dir//a.txt><dir//other><dir//sub><dir//sub/b.txt><dir//sub/cycle><dir//sub/deep><dir//sub/deep/c.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record dir/**//", "status": 0, "stdout": "<dir/><dir/other/><dir/sub/><dir/sub/cycle/><dir/sub/deep/>", "stderr": ""},
  {"source": "shopt -s globstar; record dir/**//*.txt", "status": 0, "stdout": "<dir/a.txt><dir/sub/b.txt><dir/sub/cycle/root.txt><dir/sub/deep/c.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record dir/**/sub/**", "status": 0, "stdout": "<dir/sub><dir/sub/b.txt><dir/sub/cycle><dir/sub/deep><dir/sub/deep/c.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record dir/other/**", "status": 0, "stdout": "<dir/other/>", "stderr": ""},
  {"source": "shopt -s globstar; record dir/other/**/**", "status": 0, "stdout": "<dir/other>", "stderr": ""},
  {"source": "shopt -s globstar; record root.txt/**", "status": 0, "stdout": "<root.txt/**>", "stderr": ""},
  {"source": "shopt -s globstar; record dangling/**", "status": 0, "stdout": "<dangling/**>", "stderr": ""},
  {"source": "shopt -s globstar; record filelink/**", "status": 0, "stdout": "<filelink/**>", "stderr": ""},
  {"source": "shopt -s globstar; record missing/**", "status": 0, "stdout": "<missing/**>", "stderr": ""},
  {"source": "shopt -s globstar; record dir/**/missing/**", "status": 0, "stdout": "<dir/**/missing/**>", "stderr": ""},
  {"source": "shopt -s globstar; record **/dangling/**", "status": 0, "stdout": "<**/dangling/**>", "stderr": ""},
  {"source": "shopt -s globstar; record **/filelink/**", "status": 0, "stdout": "<**/filelink/**>", "stderr": ""},
  {"source": "shopt -s globstar; record **/link/**/*.txt", "status": 0, "stdout": "<link/a.txt><link/sub/b.txt><link/sub/cycle/root.txt><link/sub/deep/c.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record **/link/**/**", "status": 0, "stdout": "<link><link/a.txt><link/other><link/sub><link/sub/b.txt><link/sub/cycle><link/sub/deep><link/sub/deep/c.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record **/**/link/*.txt", "status": 0, "stdout": "<link/a.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record dir/**/**/*.txt", "status": 0, "stdout": "<dir/a.txt><dir/sub/b.txt><dir/sub/cycle/root.txt><dir/sub/deep/c.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record ./**/**/*.txt", "status": 0, "stdout": "<./dir/a.txt><./dir/sub/b.txt><./dir/sub/cycle/root.txt><./dir/sub/deep/c.txt><./link/a.txt><./root.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record **/**//*.txt", "status": 0, "stdout": "<dir/a.txt><dir/sub/b.txt><dir/sub/cycle/root.txt><dir/sub/deep/c.txt><link/a.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record **//", "status": 0, "stdout": "<dir/><dir/other/><dir/sub/><dir/sub/cycle/><dir/sub/deep/><empty/><link/>", "stderr": ""},
  {"source": "shopt -s globstar; record dir/**/**/**/", "status": 0, "stdout": "<dir/><dir/other/><dir/sub/><dir/sub/cycle/><dir/sub/deep/>", "stderr": ""},
  {"source": "shopt -s globstar; record d*/**//*.txt", "status": 0, "stdout": "<dir/a.txt><dir/sub/b.txt><dir/sub/cycle/root.txt><dir/sub/deep/c.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record **/root*", "status": 0, "stdout": "<root.txt>", "stderr": ""},
  {"source": "shopt -s globstar; record **/link", "status": 0, "stdout": "<link>", "stderr": ""},
  {"source": "shopt -s globstar; record **/cycle", "status": 0, "stdout": "<dir/sub/cycle>", "stderr": ""},
  {"source": "shopt -s globstar; record **/**/root.txt", "status": 0, "stdout": "<root.txt>", "stderr": ""},
];
for (const fixture of fixtures) test('globstar restores recorded recursive expansion: ' + fixture.source, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/work');
  for (const path of ['/dir', '/dir/sub', '/dir/sub/deep', '/dir/other', '/.hidden', '/.hidden/nested', '/empty']) await mkdirFusePath(fs, '/work' + path);
  for (const path of ['/root.txt', '/dir/a.txt', '/dir/sub/b.txt', '/dir/sub/deep/c.txt', '/dir/.secret', '/.hidden/h.txt', '/.top']) await writeFuseFile(fs, '/work' + path, new Uint8Array());
  for (const [path, target] of [['/link', 'dir'], ['/dir/sub/cycle', '../..'], ['/dangling', 'absent'], ['/filelink', 'root.txt']]) await symlinkFusePath(fs, target!, '/work' + path!);
  let output = '';
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    output += (context.args.length ? context.args : ['']).map(value => '<' + value + '>').join(''); return { exitCode: 0 };
  } }]);
  let execution = new DurableExecution(fixture.source, { fs, commands, cwd: '/work' });
  try {
    for (let count = 0; count < 3000 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(output, fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr ? 'no match: missing/**\n' : '');
  } finally { await fs.destroy(); }
});

const repeated = [
  {
    "source": "shopt -s globstar; record **/x/**",
    "status": 0,
    "stdout": "<n/x><n/x/x><n/x/x><n/x/x/f><n/x/x/f>",
    "stderr": ""
  },
  {
    "source": "shopt -s globstar; record **/**/f",
    "status": 0,
    "stdout": "<n/x/x/f>",
    "stderr": ""
  },
  {
    "source": "shopt -s globstar; record **/x/**/f",
    "status": 0,
    "stdout": "<n/x/x/f><n/x/x/f>",
    "stderr": ""
  },
  {
    "source": "shopt -s globstar; record **/**/**/f",
    "status": 0,
    "stdout": "<n/x/x/f>",
    "stderr": ""
  },
  {
    "source": "shopt -s globstar; record **/x/**/x/**",
    "status": 0,
    "stdout": "<n/x/x><n/x/x/f>",
    "stderr": ""
  }
];
for (const fixture of repeated) test('globstar preserves distinct recursive routes: ' + fixture.source, async () => {
  const fs = createMemoryFuseFileSystem();
  for (const path of ['/n', '/n/x', '/n/x/x']) await mkdirFusePath(fs, path);
  await writeFuseFile(fs, '/n/x/x/f', new Uint8Array());
  let output = '';
  const commands = new CommandRegistry([{ name: 'record', execute: context => { output = context.args.map(value => '<' + value + '>').join(''); return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(output, fixture.stdout); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('recursive inspection and selected options survive signal changes between directories', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await mkdirFusePath(fs, '/dir'); await mkdirFusePath(fs, '/dir/sub');
  for (const path of ['/root.txt', '/dir/a.txt', '/dir/sub/b.txt']) await writeFuseFile(fs, path, new Uint8Array());
  const source = `shopt -s globstar; trap 'shopt -u globstar' USR1; record **/*.txt; record **/*.txt`;
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(source, { fs, commands }), changed = false;
  try {
    for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'after-glob-stat' && event.path === '//dir' && !changed) { changed = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(changed, true);
    assert.deepEqual(rows, [['dir/a.txt', 'dir/sub/b.txt', 'root.txt'], ['dir/a.txt']]);
  } finally { await fs.destroy(); }
});

test('globstar shares settings with functions and isolates substitution and pipeline changes', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await mkdirFusePath(fs, '/dir'); await mkdirFusePath(fs, '/dir/sub');
  for (const path of ['/root.txt', '/dir/a.txt', '/dir/sub/b.txt']) await writeFuseFile(fs, path, new Uint8Array());
  const source = `f() { shopt -s globstar; }; f;
(shopt -u globstar; record **/*.txt);
value=$(shopt -u globstar; :);
{ shopt -u globstar; record **/*.txt; } | :;
record **/*.txt`;
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.stderr.length, 0);
    assert.deepEqual(rows, [['dir/a.txt'], ['dir/a.txt'], ['dir/a.txt', 'dir/sub/b.txt', 'root.txt']]);
  } finally { await fs.destroy(); }
});

test('recursive listings retain raw directory and leaf bytes across lstat and recovery', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  await mkdirFusePath(fs, '/raw'); await writeFuseFile(fs, '/raw/raw', new Uint8Array());
  const lookup = fs.lookup.bind(fs), readdir = fs.readdir.bind(fs), encoded = new TextEncoder().encode('raw');
  fs.lookup = (parent, name, options) => lookup(parent, name.length === 1 && name[0] === 255 ? encoded : name, options);
  fs.readdir = async (...args) => {
    const page = await readdir(...args);
    return { ...page, entries: page.entries.map(entry => ({ ...entry, name: new TextDecoder().decode(entry.name) === 'raw' ? new Uint8Array([255]) : entry.name })) };
  };
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 };
  } }]);
  const source = 'shopt -s globstar; record **';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [[...['dev', 'dev/fd', 'dev/fd/0', 'dev/fd/1', 'dev/fd/2', 'dev/stderr', 'dev/stdin', 'dev/stdout'].map(name => [...new TextEncoder().encode(name)]), [255], [255, 47, 255]]]);
  } finally { await fs.destroy(); }
});

test('recursive checkpoint validation rejects invented traversal modes and retains enumeration ceilings', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  await mkdirFusePath(fs, '/dir'); await writeFuseFile(fs, '/dir/a', new Uint8Array());
  const source = 'shopt -s globstar; : **';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    while ((await execution.step()).kind !== 'before-glob-stat') { /* Save the pending recursive lstat. */ }
    const snapshot = execution.snapshot();
    for (const mutate of [
      (state: Snapshot) => { state.globstar = null as unknown as boolean; },
      (state: Snapshot) => { Object.assign(state.frames.at(-1)!, { globstar: false }); },
      (state: Snapshot) => { const frame = state.frames.at(-1)!; if (frame.kind === 'glob') Object.assign(frame.current!, { recursive: 'other' }); },
      (state: Snapshot) => { const frame = state.frames.at(-1)!; if (frame.kind === 'glob') Object.assign(frame.current!, { recursive: 'read' }); },
      (state: Snapshot) => { const frame = state.frames.at(-1)!; if (frame.kind === 'glob') delete frame.current!.recursive; },
      (state: Snapshot) => { const frame = state.frames.at(-1)!; if (frame.kind === 'glob') frame.current!.index = frame.components.length; },
    ]) {
      const state = JSON.parse(snapshot) as Snapshot; mutate(state);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i);
    }
    const state = JSON.parse(snapshot) as Snapshot;
    let restored = DurableExecution.restore(source, snapshot, { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, limits: { maxGlobEntries: state.globEntries } });
    restored = DurableExecution.restore(source, restored.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, limits: { maxGlobEntries: 1000 }, fileOpenings: restored.fileOpenings, directoryOpenings: restored.directoryOpenings });
    await assert.rejects(restored.run(), /glob|EFBIG/i);
  } finally { await fs.destroy(); }
});

test('live recursive pauses save the directory queue and resume without re-reading completed listings', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await mkdirFusePath(fs, '/dir'); await writeFuseFile(fs, '/dir/old', new Uint8Array());
  const source = 'shopt -s globstar; record **';
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  let reads = 0;
  const readdir = fs.readdir.bind(fs); fs.readdir = async (...args) => { if (args[3] > 0) reads++; return readdir(...args); };
  const execution = new DurableExecution(source, { fs, commands });
  const reached = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'after-glob-directory' && event.path === '//dir/') { reached.resolve(); return 'pause'; }
  } });
  try {
    await reached.promise; await execution.pause();
    assert.equal(reads, 2);
    const checkpoint = execution.snapshot();
    await writeFuseFile(fs, '/dir/new', new Uint8Array());
    execution.resume(); await running;
    const restored = DurableExecution.restore(source, checkpoint, { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }); await restored.run();
    assert.equal(reads, 2); assert.deepEqual(rows, Array.from({ length: 2 }, () => ['dev', 'dev/fd', 'dev/fd/0', 'dev/fd/1', 'dev/fd/2', 'dev/stderr', 'dev/stdin', 'dev/stdout', 'dir', 'dir/old']));
  } finally { await fs.destroy(); }
});
