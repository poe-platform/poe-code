import { mkdirFusePath, readFuseFile, readlinkFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import listingFixtures from '../tests/list-fixtures.json' with { type: 'json' };
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crc32 } from 'node:zlib';
import { chunks, run } from '../tests/helpers.js';
import { humanListing } from './xz-list.js';
import { parseOptions } from './options.js';

test('XZ listing validates a multi-window index', async () => {
  // Repeat the first native block: 24 compressed bytes representing "hell".
  const fixture = Buffer.from(listingFixtures.find(value => value.name === 'blocks')!.hex, 'hex');
  const count = 32768;
  const index = Buffer.alloc(4 + count * 2 + 4);
  index.set([0, 0x80, 0x80, 2]); // Index indicator and VLI block count.
  for (let i = 0; i < count; i++) index.set([24, 4], 4 + i * 2);
  index.writeUInt32LE(crc32(index.subarray(0, -4)), index.length - 4);
  const footer = Buffer.from(fixture.subarray(-12));
  footer.writeUInt32LE(index.length / 4 - 1, 4);
  footer.writeUInt32LE(crc32(footer.subarray(4, 10)), 0);
  const blocks = Buffer.alloc(count * 24);
  for (let i = 0; i < count; i++) blocks.set(fixture.subarray(12, 36), i * 24);
  const archive = Buffer.concat([fixture.subarray(0, 12), blocks, index, footer]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/many.xz', archive);
  const result = await run('xz', ['--robot', '-l', '/many.xz'], chunks(), { fs: fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString(), `name\t/many.xz\nfile\t1\t32768\t${archive.length}\t131072\t6.500\tCRC32\t0\ntotals\t1\t32768\t${archive.length}\t131072\t6.500\tCRC32\t0\t1\n`);
  for (const offset of [65535, 65537]) {
    const damaged = Buffer.from(archive);
    damaged[12 + blocks.length + offset]! ^= 1;
    await writeFuseFile(fs, '/many.xz', damaged);
    const invalid = await run('xz', ['-l', '/many.xz'], chunks(), { fs: fs });
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stderr, 'xz: /many.xz: Compressed data is corrupt\n');
  }
});

for (const size of [0, 1, 4, 8, 12, 16, 23, 24, 25, 32, 1024, 1717]) {
  test(`XZ listing classifies non-XZ input of ${size} bytes`, async () => {
    const fs = createMemoryFuseFileSystem();
    const bytes = Buffer.alloc(size, 97);
    await writeFuseFile(fs, '/plain', bytes);
    const result = await run('xz', ['-l', 'plain'], chunks(), { fs: fs });
    const diagnostic = size === 0 ? 'File is empty'
      : size < 24 ? 'Too small to be a valid .xz file' : 'File format not recognized';
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, `xz: plain: ${diagnostic}\n`);
    assert.equal(result.stdout.toString(), '');
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/plain')), bytes);
  });
}

test('XZ listing still reports a truncated XZ footer as corruption', async () => {
  const fixture = listingFixtures.find(value => value.name === 'blocks')!;
  const bytes = Buffer.from(fixture.hex, 'hex');
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/broken.xz', bytes.subarray(0, bytes.length - 4));
  const result = await run('xz', ['-l', 'broken.xz'], chunks(), { fs: fs });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, 'xz: broken.xz: Compressed data is corrupt\n');
});

test('XZ human units and list mode selectors match native', () => {
  assert.match(humanListing({ streams: 1, blocks: 1, compressed: 76, uncompressed: 1024, padding: 0, checks: new Set([4]) }, 'data.xz'), /1024 B/);
  assert.match(humanListing({ streams: 1, blocks: 1, compressed: 284, uncompressed: 1048576, padding: 0, checks: new Set([4]) }, 'data.xz'), /1024\.0 KiB/);
  assert.equal(parseOptions('xz', ['--list', '-d']).xzList, undefined);
  assert.throws(() => parseOptions('xz', ['--list', '--format=raw']));
});

test('XZ robot listing reads metadata and preserves files', async () => {
  const encoded = await run('xz', ['-3c', '--block-size=4'], chunks(Buffer.from('hello world')));
  const fs = encoded.fs;
  await writeFuseFile(fs, '/data.xz', encoded.stdout);
  const result = await run('xz', ['--robot', '--list', '/data.xz'], chunks(), { fs: fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString(), 'name\t/data.xz\nfile\t1\t3\t120\t11\t---\tCRC64\t0\ntotals\t1\t3\t120\t11\t---\tCRC64\t0\t1\n');
  assert.deepEqual(Buffer.from(await readFuseFile(fs, '/data.xz')), encoded.stdout);
  assert.equal((await run('xz', ['--list', '--lzma2=dict=bad', '/data.xz'], chunks(), { fs: fs })).exitCode, 1);
  assert.equal((await run('xz', ['--list', '--lzma2', '--x86', '/data.xz'], chunks(), { fs: fs })).exitCode, 0);
  assert.equal((await run('xz', ['--list', '--memlimit=1', '/data.xz'], chunks(), { fs: fs })).exitCode, 1);
  assert.equal((await run('xz', ['--list', '--memlimit=1MiB', '/data.xz'], chunks(), { fs: fs })).exitCode, 0);
  // Listing does not validate the compressed payload, unlike --test.
  const damaged = encoded.stdout.slice();
  damaged[28] = damaged[28]! ^ 255;
  await writeFuseFile(fs, '/data.xz', damaged);
  assert.equal((await run('xz', ['--list', '/data.xz'], chunks(), { fs: fs })).exitCode, 0);
  assert.equal((await run('xz', ['-t', '/data.xz'], chunks(), { fs: fs })).exitCode, 1);
});
test('XZ listing checks indices, concatenated streams and stdin restrictions', async () => {
  const encoded = await run('xz', ['-3c'], chunks(Buffer.from('hello world')));
  const fs = encoded.fs;
  const concatenated = Buffer.concat([encoded.stdout, Buffer.alloc(4), encoded.stdout, Buffer.alloc(8)]);
  await writeFuseFile(fs, '/data.xz', concatenated);
  const result = await run('xzcat', ['--list', '--robot', '/data.xz'], chunks(), { fs: fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout.toString(), /file\t2\t2\t148\t22\t6\.727\tCRC64\t12/);
  const corrupt = concatenated.slice();
  corrupt[corrupt.length - 17] = corrupt[corrupt.length - 17]! ^ 1;
  await writeFuseFile(fs, '/data.xz', corrupt);
  assert.equal((await run('xz', ['--list', '/data.xz'], chunks(), { fs: fs })).exitCode, 1);
  assert.equal((await run('xz', ['--list'], chunks(encoded.stdout))).exitCode, 1);
  const missing = await run('xz', ['--robot', '--list', '/missing', '/data.xz'], chunks(), { fs: fs });
  assert.equal(missing.exitCode, 1);
  assert.match(missing.stdout.toString(), /totals\t0\t0\t0\t0\t---\tNone\t0\t0/);
});

test('XZ human listing prints a header only when a file can be listed', async () => {
  const fixture = listingFixtures.find(value => value.name === 'blocks')!;
  const bytes = Buffer.from(fixture.hex, 'hex');
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/data.xz', bytes);
  await writeFuseFile(fs, '/bad.xz', bytes.subarray(0, bytes.length - 4));
  const expected = fixture.outputs.find(value => value.args.length === 1 && value.args[0] === '-l')!.stdout;
  for (const operand of ['bad.xz', 'missing.xz', '-']) {
    const failed = await run('xz', ['-l', operand], chunks(), { fs: fs });
    assert.equal(failed.exitCode, 1, operand);
    assert.equal(failed.stdout.toString(), '', operand);
    assert.notEqual(failed.stderr, '', operand);
    for (const operands of [[operand, 'data.xz'], ['data.xz', operand]]) {
      const mixed = await run('xz', ['-l', ...operands], chunks(), { fs: fs });
      assert.equal(mixed.exitCode, 1, operands.join(' '));
      assert.equal(mixed.stdout.toString(), expected, operands.join(' '));
    }
  }
});

// Captured with XZ Utils 5.8.4, LC_ALL=C; archives are identical in the VFS.
test('XZ listing follows VFS symlinks and preserves the operand name and files', async () => {
  const fixture = listingFixtures.find(value => value.name === 'blocks')!;
  const fs = createMemoryFuseFileSystem();
  const bytes = Buffer.from(fixture.hex, 'hex');
  await mkdirFusePath(fs, '/archives');
  await writeFuseFile(fs, '/archives/data.xz', bytes);
  await symlinkFusePath(fs, 'archives/data.xz', '/link.xz');
  for (const args of [['-l'], ['-lv'], ['-lvv'], ['--robot', '-l']]) {
    const direct = await run('xz', [...args, 'archives/data.xz'], chunks(), { fs: fs });
    const linked = await run('xz', [...args, 'link.xz'], chunks(), { fs: fs });
    assert.equal(linked.exitCode, 0, linked.stderr);
    assert.equal(linked.stdout.toString(), direct.stdout.toString().replaceAll('archives/data.xz', 'link.xz'));
  }
  for (const args of [[], ['-d'], ['-df']]) {
    assert.equal((await run('xz', [...args, 'link.xz'], chunks(), { fs: fs })).exitCode, 1);
  }
  assert.equal(await readlinkFusePath(fs, '/link.xz'), 'archives/data.xz');
  assert.deepEqual(Buffer.from(await readFuseFile(fs, '/archives/data.xz')), bytes);
});

test('XZ listing rejects dangling, cyclic and directory symlink targets', async () => {
  const fs = createMemoryFuseFileSystem();
  await symlinkFusePath(fs, 'missing.xz', '/dangling.xz');
  await symlinkFusePath(fs, 'cycle.xz', '/cycle.xz');
  await mkdirFusePath(fs, '/directory');
  await symlinkFusePath(fs, 'directory', '/directory.xz');
  for (const name of ['dangling.xz', 'cycle.xz', 'directory.xz']) {
    assert.equal((await run('xz', ['-l', name], chunks(), { fs: fs })).exitCode, 1);
  }
});

test('XZ symlink listing rejects a target replaced before the checked read', async () => {
  const fixture = listingFixtures.find(value => value.name === 'blocks')!;
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/data.xz', Buffer.from(fixture.hex, 'hex'));
  await symlinkFusePath(fs, 'data.xz', '/link.xz');
  const open = fs.open;
  fs.open = async (...args) => {
    await fs.unlink!(fs.root, new TextEncoder().encode('data.xz'));
    await writeFuseFile(fs, '/data.xz', Buffer.from(fixture.hex, 'hex'));
    return open(...args);
  };
  const result = await run('xz', ['-l', 'link.xz'], chunks(), { fs: fs });
  assert.equal(result.exitCode, 1);
  assert.doesNotMatch(result.stderr, /non-symlink/);
  assert.doesNotMatch(result.stdout.toString(), /link.xz/);
});

for (const fixture of listingFixtures) {
  test(`XZ listing matches native at every verbosity: ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, '/data.xz', Buffer.from(fixture.hex, 'hex'));
    for (const { args, stdout } of fixture.outputs) {
      const result = await run('xz', [...args, 'data.xz'], chunks(), { fs: fs });
      assert.equal(result.exitCode, 0, result.stderr);
      // liblzma's estimates include native structs: wasm32 uses smaller pointers
      // than the arm64 build that captured these fixtures. All other fields match.
      const memory = fixture.name === 'filters' ? 131888 : fixture.name === 'empty' ? 0
        : fixture.name === 'arm64' || fixture.name === 'riscv' ? 8455672 : 8454648;
      const expected = args.includes('--robot') ? stdout.split('\n').map(line => {
        const fields = line.split('\t');
        if (fields[0] === 'block' && fields.length > 10) fields[14] = String(memory);
        if (fields[0] === 'summary') fields[1] = String(memory);
        if (fields[0] === 'totals' && fields.length > 10) fields[9] = String(memory);
        return fields.join('\t');
      }).join('\n') : stdout;
      assert.equal(result.stdout.toString(), expected, args.join(' '));
    }
  });
}

test('very verbose listing validates headers without decoding block payloads', async () => {
  const fixture = listingFixtures.find(value => value.name === 'blocks')!;
  const fs = createMemoryFuseFileSystem();
  const bytes = Buffer.from(fixture.hex, 'hex');
  bytes[24] = bytes[24]! ^ 255;
  await writeFuseFile(fs, '/data.xz', bytes);
  assert.equal((await run('xz', ['-lvv', 'data.xz'], chunks(), { fs: fs })).exitCode, 0);
  assert.equal((await run('xz', ['-t', 'data.xz'], chunks(), { fs: fs })).exitCode, 1);
  bytes[20] = bytes[20]! ^ 1; // Block Header CRC
  await writeFuseFile(fs, '/data.xz', bytes);
  assert.equal((await run('xz', ['-lv', 'data.xz'], chunks(), { fs: fs })).exitCode, 0);
  const invalid = await run('xz', ['-lvv', 'data.xz'], chunks(), { fs: fs });
  assert.equal(invalid.exitCode, 1);
  assert.match(invalid.stderr, /Compressed data is corrupt/);
});

test('long verbose flags and repeated verbosity select detailed listing', () => {
  assert.equal(parseOptions('xz', ['--list', '--verbose', '--verbose']).xzVerbose, 2);
  assert.equal(parseOptions('xz', ['-lvvv']).xzVerbose, 2);
});
