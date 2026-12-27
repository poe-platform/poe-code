import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource, type CommandDefinition } from 'safe-bash-contracts';
import { createIdentifyCommand, createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

const colors = ['red', 'blue', 'lime'];
const pixels = ['ff0000ff', '0000ffff', '00ff00ff'];

for (const { name, output, extension, options, joined } of [
  { name: 'ICO +adjoin', output: '/split-%d.ico', extension: 'ico', options: ['+adjoin'], joined: false },
  { name: 'CUR', output: '/split-%d.cur', extension: 'cur', options: [], joined: false },
  { name: 'ICN', output: '/split-%d.icn', extension: 'icn', options: [], joined: false },
  { name: 'ICON', output: 'ICON:/split-%d.ico', extension: 'ico', options: [], joined: false },
  { name: 'joined ICO', output: '/joined.ico', extension: 'ico', options: [], joined: true },
]) {
  for (const count of [1, 2, 3]) test(`${name} writes valid directories and colors for ${count} images`, async () => {
    const fs = createMemoryFuseFileSystem();
    async function run(command: CommandDefinition, args: string[]) {
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await command.execute({
        command: command.name, args, fs, cwd: '/', env: {}, stdin: toByteSource(''),
        signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), '');
      return Buffer.concat(stdout);
    }
    try {
      assert.equal((await run(createMagickCommand(), [
        '-size', '2x2', ...colors.slice(0, count).map(color => `xc:${color}`), ...options, output,
      ])).length, 0);
      for (let index = 0; index < (joined ? 1 : count); index++) {
        const path = joined ? '/joined.ico' : `/split-${index}.${extension}`;
        const bytes = Buffer.from(await readFuseFile(fs, path));
        const entries = joined ? count : 1;
        assert.equal(bytes.readUInt16LE(0), 0);
        // CUR retains the existing ICO resource type; this does not add hotspots.
        assert.equal(bytes.readUInt16LE(2), 1);
        assert.equal(bytes.readUInt16LE(4), entries, path);
        let end = 6 + entries * 16;
        for (let entry = 0; entry < entries; entry++) {
          const directory = 6 + entry * 16;
          assert.equal(bytes[directory], 2);
          assert.equal(bytes[directory + 1], 2);
          const length = bytes.readUInt32LE(directory + 8);
          const offset = bytes.readUInt32LE(directory + 12);
          assert.ok(length > 0);
          assert.equal(offset, end, 'payload follows the directory or preceding payload');
          end = offset + length;
          assert.ok(end <= bytes.length, 'payload is within the file');
        }
        assert.equal(end, bytes.length);
        assert.equal((await run(createIdentifyCommand(), ['-format', '%wx%h\n', path])).toString(), '2x2\n'.repeat(entries));
        const expected = (joined ? pixels.slice(0, count) : [pixels[index]!]).map(pixel => pixel.repeat(4)).join('');
        assert.equal((await run(createMagickCommand(), [path, '-depth', '8', 'rgba:-'])).toString('hex'), expected);
      }
    } finally { await fs.destroy(); }
  });
}
