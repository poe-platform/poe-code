import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { FsError, mkdirFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

const fixtures = [
  {"source": "record closed/*", "status": 0, "stdout": "<closed/*>", "stderr": ""},
  {"source": "shopt -s globstar; record closed/**", "status": 0, "stdout": "<closed/**>", "stderr": ""},
  {"source": "shopt -s globstar; record **", "status": 0, "stdout": "<closed>", "stderr": ""},
  {"source": "shopt -s globstar; record **/*", "status": 0, "stdout": "<closed>", "stderr": ""},
  {"source": "shopt -s globstar; record **/x", "status": 0, "stdout": "<closed/x>", "stderr": ""},
  {"source": "record closed/x", "status": 0, "stdout": "<closed/x>", "stderr": ""},
  {"source": "shopt -s globstar; record closed/**/x", "status": 0, "stdout": "<closed/**/x>", "stderr": ""},
  {"source": "shopt -s globstar; record closed/**/", "status": 0, "stdout": "<closed/**/>", "stderr": ""},
  {"source": "shopt -s failglob; record closed/*", "status": 1, "stdout": "", "stderr": "bash: line 1: no match: closed/*\n"},
];
for (const fixture of fixtures) test('glob keeps unreadable-directory behavior after recovery: ' + fixture.source, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/fixture/closed', { recursive: true }); await writeFuseFile(fs, '/fixture/closed/x', new Uint8Array());
  const restricted = new WeakSet<object>();
  const lookup = fs.lookup.bind(fs), open = fs.opendir.bind(fs);
  fs.lookup = async (parent, name, options) => {
    const entry = await lookup(parent, name, options);
    if (new TextDecoder().decode(name) === 'closed') restricted.add(entry.ino);
    return entry;
  };
  fs.opendir = async (inode, options) => { if (restricted.has(inode)) throw new FsError('EACCES'); return open(inode, options); };
  let output = '';
  const commands = new CommandRegistry([{ name: 'record', execute: context => { output += context.args.map(value => '<' + value + '>').join(''); return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(fixture.source, { fs, commands, cwd: '/fixture' });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(output, fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr ? 'no match: closed/*\n' : '');
  } finally { await fs.destroy(); }
});

const partialFixtures = [
  {"source": "record closed/*", "limit": "0", "status": 0, "stdout": "<closed/*>", "stderr": ""},
  {"source": "shopt -s globstar; record closed/**", "limit": "0", "status": 0, "stdout": "<closed/>", "stderr": ""},
  {"source": "shopt -u globskipdots; record closed/.*", "limit": "0", "status": 0, "stdout": "<closed/.*>", "stderr": ""},
  {"source": "shopt -s globstar; record closed/**/x", "limit": "0", "status": 0, "stdout": "<closed/x>", "stderr": ""},
  {"source": "record closed/*", "limit": "1", "status": 0, "stdout": "<closed/x>", "stderr": ""},
  {"source": "shopt -s globstar; record closed/**", "limit": "1", "status": 0, "stdout": "<closed/><closed/x>", "stderr": ""},
  {"source": "shopt -u globskipdots; record closed/.*", "limit": "1", "status": 0, "stdout": "<closed/.><closed/..>", "stderr": ""},
  {"source": "shopt -s globstar; record closed/**/x", "limit": "1", "status": 0, "stdout": "<closed/x>", "stderr": ""},
];
for (const fixture of partialFixtures) test('glob retains successful pages before an unavailable read: ' + fixture.source + '/' + fixture.limit, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/closed'); await writeFuseFile(fs, '/closed/x', new Uint8Array());
  const read = fs.readdir.bind(fs);
  fs.readdir = async (ino, handle, offset, maximum, options) => {
    if (fixture.limit === '0' || offset !== 0n) throw new FsError('EACCES');
    const page = await read(ino, handle, offset, maximum, options); return { ...page, eof: false };
  };
  let output = '';
  const commands = new CommandRegistry([{ name: 'record', execute: context => { output = context.args.map(value => '<' + value + '>').join(''); return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(output, fixture.stdout); assert.equal(execution.result.stderr.length, 0);
    if (fixture.limit === '1') assert.ok((JSON.parse(execution.snapshot()) as Snapshot).globEntries > 0);
  } finally { await fs.destroy(); }
});

test('unavailable directory operations retain their primary error when inode cleanup also fails', async () => {
  for (const operation of ['open', 'read'] as const) {
    const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
    await mkdirFusePath(fs, '/dir');
    const readFailure = new FsError('EACCES'), cleanupFailure = new FsError('EIO');
    const forget = fs.forget.bind(fs);
    if (operation === 'open') fs.opendir = async () => { throw readFailure; };
    else fs.readdir = async () => { throw readFailure; };
    fs.forget = async (...args) => { await forget(...args); throw cleanupFailure; };
    const execution = new DurableExecution(': *', { fs, commands, cwd: '/dir' });
    try {
      await assert.rejects(execution.run(), reason => reason === readFailure);
      await assert.rejects(execution.run(), reason => reason === readFailure);
    } finally { fs.forget = forget; await fs.destroy(); }
  }
});

test('a saved denied open stays unmatched after access changes, while the next word reads again', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await mkdirFusePath(fs, '/closed'); await writeFuseFile(fs, '/closed/x', new Uint8Array());
  const open = fs.opendir.bind(fs), release = fs.releasedir.bind(fs);
  let denied = true, opens = 0, closes = 0;
  fs.opendir = async (...args) => { opens++; if (denied) throw new FsError('EACCES'); return open(...args); };
  fs.releasedir = async (...args) => { closes++; await release(...args); };
  const source = 'shopt -u globskipdots; record closed/.*; record closed/*';
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'after-glob-directory') denied = false;
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(opens, 2); assert.equal(closes, 1);
    assert.deepEqual(rows, [['closed/.*'], ['closed/x']]);
  } finally { await fs.destroy(); }
});

for (const kind of ['null-page', 'entries', 'eof', 'empty-page', 'oversized-page', 'entry', 'name', 'nul', 'slash', 'dot', 'dotdot', 'type', 'zero-cookie', 'large-cookie', 'repeated-cookie', 'cookie-cycle']) {
  test('glob rejects malformed directory pages and closes their handle: ' + kind, async () => {
    const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
    const release = fs.releasedir.bind(fs); let closes = 0, reads = 0;
    fs.releasedir = async (...args) => { closes++; await release(...args); };
    fs.readdir = async (_ino, _handle, offset, maximum) => {
      reads++;
      const entry: Record<string, unknown> = { name: new Uint8Array([97]), type: 'file', nextOffset: offset + 1n };
      const page: Record<string, unknown> = { entries: [entry], eof: true };
      if (kind === 'null-page') return null as unknown as Awaited<ReturnType<typeof fs.readdir>>;
      if (kind === 'entries') page.entries = {};
      if (kind === 'eof') page.eof = 1;
      if (kind === 'empty-page') { page.entries = []; page.eof = false; }
      if (kind === 'oversized-page') page.entries = Array.from({ length: maximum + 1 }, () => entry);
      if (kind === 'entry') page.entries = [null];
      if (kind === 'name') entry.name = new Uint16Array([97]);
      if (kind === 'nul') entry.name = new Uint8Array([0]);
      if (kind === 'slash') entry.name = new Uint8Array([47]);
      if (kind === 'dot') entry.name = new Uint8Array([46]);
      if (kind === 'dotdot') entry.name = new Uint8Array([46, 46]);
      if (kind === 'type') entry.type = 'unknown';
      if (kind === 'zero-cookie') entry.nextOffset = 0n;
      if (kind === 'large-cookie') entry.nextOffset = 1n << 64n;
      if (kind === 'repeated-cookie') { page.eof = false; entry.nextOffset = 1n; }
      if (kind === 'cookie-cycle') { page.eof = false; entry.nextOffset = offset === 1n ? 2n : 1n; }
      return page as unknown as Awaited<ReturnType<typeof fs.readdir>>;
    };
    const execution = new DurableExecution(': *', { fs, commands, limits: { maxGlobEntries: 20 } });
    try {
      await assert.rejects(execution.run(), reason => reason instanceof FsError && reason.code === 'EIO');
      assert.equal(closes, 1); assert.ok(reads <= 3);
      const previous = reads;
      await assert.rejects(execution.run(), reason => reason instanceof FsError && reason.code === 'EIO');
      assert.equal(reads, previous);
    } finally { await fs.destroy(); }
  });
}

test('glob reads use intrinsic byte lengths and accept owned names from another realm', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await mkdirFusePath(fs, '/plain');
  const name = runInNewContext('new Uint8Array([97, 98])') as Uint8Array;
  Object.defineProperty(name, 'length', { value: 0 });
  Object.defineProperty(name, Symbol.toStringTag, { value: 'forged' });
  fs.readdir = async () => ({ entries: [{ name, type: 'file', nextOffset: 1n }], eof: true });
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  try {
    const limited = new DurableExecution('record *', { fs, commands, cwd: '/plain', limits: { maxGlobBytes: 1 } });
    await assert.rejects(limited.run(), reason => reason instanceof FsError && reason.code === 'EFBIG');
    assert.deepEqual(rows, []);
    const execution = new DurableExecution('record *', { fs, commands, cwd: '/plain' });
    await execution.run(); assert.deepEqual(rows, [['ab']]);
  } finally { await fs.destroy(); }
});

test('partial directory reads carry their entry usage through later expansions and restores', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  await writeFuseFile(fs, '/x', new Uint8Array());
  const read = fs.readdir.bind(fs);
  fs.readdir = async (ino, handle, offset, maximum, options) => {
    if (offset !== 0n) throw new FsError('EACCES');
    const page = await read(ino, handle, offset, maximum, options); return { ...page, eof: false };
  };
  const source = ': *; : *';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxGlobEntries: 2 } });
  try {
    while ((await execution.step()).kind !== 'after-command') execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    const state = JSON.parse(execution.snapshot()) as Snapshot; assert.equal(state.globEntries, 2);
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, limits: { maxGlobEntries: 1000 }, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    await assert.rejects(execution.run(), reason => reason instanceof FsError && reason.code === 'EFBIG');
  } finally { await fs.destroy(); }
});

test('directory cancellation is fatal even when the abort reason resembles an unavailable path', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), controller = new AbortController();
  const reason = new FsError('EACCES'), release = fs.releasedir.bind(fs); let closes = 0;
  fs.readdir = async () => { controller.abort(reason); throw reason; };
  fs.releasedir = async (...args) => { closes++; await release(...args); };
  const execution = new DurableExecution(': *', { fs, commands, signal: controller.signal });
  try { await assert.rejects(execution.run(), error => error === reason); assert.equal(closes, 1); }
  finally { await fs.destroy(); }
});

test('snapshot validation rejects incompatible directory page evidence', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  await writeFuseFile(fs, '/x', new Uint8Array());
  const source = ': *', execution = new DurableExecution(source, { fs, commands });
  try {
    while ((await execution.step()).kind !== 'after-glob-directory') { /* Capture a completed page. */ }
    for (const value of [false, null, 'yes']) {
      const state = JSON.parse(execution.snapshot()) as Snapshot;
      Object.assign(state.frames.at(-1)!, { readPage: value });
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i);
    }
  } finally { await fs.destroy(); }
});
