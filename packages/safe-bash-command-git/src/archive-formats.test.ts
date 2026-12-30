import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('archive writes ZIP files for an explicit format or output extension through WASM', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo', { recursive: true });
  const run = runner(fs);
  assert.equal((await run(['init', '-b', 'main'])).exitCode, 0);
  await writeFuseFile(fs, '/repo/report', new TextEncoder().encode('approved\n'));
  await writeFuseFile(fs, '/repo/forecast', new TextEncoder().encode('draft\n'));
  assert.equal((await run(['add', '-A'])).exitCode, 0);
  assert.equal((await run(['commit', '-m', 'release'])).exitCode, 0);

  const head = (await run(['rev-parse', 'HEAD'])).stdout.trim();
  for (const args of [
    ['--format=zip', '-o', 'release.zip'],
    ['--format', 'zip', '--output=release.zip'],
    ['--output', 'release.zip'],
  ]) {
    const result = await run(['archive', ...args, 'HEAD']);
    assert.equal(result.exitCode, 0, result.stderr);
    const bytes = await readFuseFile(fs, '/repo/release.zip');
    assert.deepEqual(bytes.subarray(0, 4), new Uint8Array([80, 75, 3, 4]));
    assert.deepEqual(bytes.subarray(-62, -58), new Uint8Array([80, 75, 5, 6]));
    assert.equal(new TextDecoder().decode(bytes.subarray(-40)), head);
  }

  const result = await run(['archive', '--format=tar', '-o', 'release.zip', 'HEAD']);
  assert.equal(result.exitCode, 0, result.stderr);
  const bytes = await readFuseFile(fs, '/repo/release.zip');
  assert.equal(new TextDecoder().decode(bytes.subarray(257, 262)), 'ustar');
});

test('archive ZIP keeps committed executable bits through WASM', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo', { recursive: true });
  const run = runner(fs);
  assert.equal((await run(['init', '-b', 'main'])).exitCode, 0);
  for (const [name, mode] of [['program', 0o755], ['document', 0o644]] as const) {
    await writeFuseFile(fs, `/repo/${name}`, new TextEncoder().encode(`${name}\n`), { mode });
  }
  for (const args of [['add', '.'], ['commit', '-m', 'release']]) {
    const result = await run(args);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  const tree = await run(['ls-tree', 'HEAD']);
  assert.match(tree.stdout, /100755 blob [a-f0-9]+\tprogram/);
  assert.match(tree.stdout, /100644 blob [a-f0-9]+\tdocument/);

  // Recorded Git 2.56.1 ZIP external attributes: program has 0o111,
  // document has zero executable bits. Read the central directory directly.
  for (const [name, executable] of [['program', 0o111], ['document', 0]] as const) {
    const result = await run(['archive', '--format=zip', '--prefix=release/', '-o', 'release.zip', 'HEAD', name]);
    assert.equal(result.exitCode, 0, result.stderr);
    const bytes = await readFuseFile(fs, '/repo/release.zip');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    assert.equal(view.getUint32(bytes.length - 62, true), 0x06054b50);
    assert.equal(view.getUint16(bytes.length - 52, true), 2);
    let directory = view.getUint32(bytes.length - 46, true);
    assert.equal((view.getUint32(directory + 38, true) >>> 16) & 0o170000, 0o040000);
    directory += 46 + view.getUint16(directory + 28, true) + view.getUint16(directory + 30, true) + view.getUint16(directory + 32, true);
    assert.equal(view.getUint32(directory, true), 0x02014b50);
    assert.equal((view.getUint32(directory + 38, true) >>> 16) & 0o111, executable);
    const nameLength = view.getUint16(directory + 28, true);
    assert.equal(new TextDecoder().decode(bytes.subarray(directory + 46, directory + 46 + nameLength)), `release/${name}`);
  }
});
