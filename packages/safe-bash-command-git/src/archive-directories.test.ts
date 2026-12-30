import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('archive retains empty directories after excluding their placeholders through WASM', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo/nested/empty', { recursive: true });
  await mkdirFusePath(fs, '/repo/omit', { recursive: true });
  const run = runner(fs);
  for (const [path, content] of [
    ['.gitattributes', 'nested/empty/.keep export-ignore\nomit/ export-ignore\n'],
    ['nested/empty/.keep', 'placeholder'],
    ['omit/file', 'ignored'],
  ]) {
    await writeFuseFile(fs, `/repo/${path}`, new TextEncoder().encode(content));
  }
  for (const args of [['init', '-b', 'main'], ['add', '.'], ['commit', '-m', 'release']]) {
    const result = await run(args);
    assert.equal(result.exitCode, 0, result.stderr);
  }

  for (const format of ['tar', 'zip']) {
    for (const prefix of ['', 'release/']) {
      for (const paths of [[], ['nested/empty'], ['nested/empty/.keep'], ['omit']]) {
        const result = await run(['archive', '--format', format, `--prefix=${prefix}`, '-o', '/archive', 'HEAD', ...paths]);
        assert.equal(result.exitCode, 0, result.stderr);
        const bytes = Buffer.from(await readFuseFile(fs, '/archive'));
        const directories: string[] = [];
        const files: string[] = [];
        if (format === 'zip') {
          const end = bytes.length - 62; // End record plus the 40-byte commit comment.
          assert.equal(bytes.readUInt32LE(end), 0x06054b50);
          let offset = bytes.readUInt32LE(end + 16);
          for (let index = 0; index < bytes.readUInt16LE(end + 10); index++) {
            assert.equal(bytes.readUInt32LE(offset), 0x02014b50);
            const nameLength = bytes.readUInt16LE(offset + 28);
            const name = bytes.subarray(offset + 46, offset + 46 + nameLength).toString();
            if ((bytes.readUInt32LE(offset + 38) >>> 16 & 0o170000) === 0o040000) {
              assert.equal(bytes.readUInt32LE(offset + 24), 0);
              directories.push(name);
            } else files.push(name);
            offset += 46 + nameLength + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
          }
        } else {
          let offset = 0;
          while (bytes[offset]) {
            const name = bytes.subarray(offset, offset + 100).toString().split('\0')[0]!;
            const size = Number.parseInt(bytes.subarray(offset + 124, offset + 136).toString(), 8);
            if (bytes[offset + 156] === 0x35) {
              assert.equal(size, 0);
              directories.push(name);
            } else if (bytes[offset + 156] === 0x30) files.push(name);
            offset += 512 + Math.ceil(size / 512) * 512;
          }
        }
        assert.deepEqual(directories, [
          ...(prefix ? [prefix] : []),
          ...(paths[0] === 'omit' ? [] : [`${prefix}nested/`, `${prefix}nested/empty/`]),
        ]);
        assert.deepEqual(files, paths.length ? [] : [`${prefix}.gitattributes`]);
      }
    }
  }
});
