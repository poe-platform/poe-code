import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

function boxes(bytes: Buffer): { type: string; data: Buffer }[] {
  const result = [];
  for (let offset = 0; offset < bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    assert.ok(size >= 8 && offset + size <= bytes.length);
    result.push({ type: bytes.toString('ascii', offset + 4, offset + 8),
      data: bytes.subarray(offset + 8, offset + size) });
    offset += size;
  }
  return result;
}

// Read the encoded BMFF tracks independently of ImageMagick's loop metadata.
// libheif's established one-play representation omits edts/elst; absent edits
// are unspecified to libavif, not an explicit request for infinite playback.
for (const plays of [1, 2, 3, 0]) for (const alpha of [255, 128]) {
  test(`AVIF writer total plays=${plays} alpha=${alpha}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const run = async (args: string[]) => {
        let stdout = '', stderr = '';
        const result = await createMagickCommand().execute({
          command: 'magick', args, fs, cwd: '/', env: {}, stdin: toByteSource(''),
          signal: AbortSignal.timeout(10000),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
        return stdout;
      };
      await run([
        '-delay', '10', '-size', '8x6', `xc:#000000${alpha === 255 ? '' : alpha.toString(16)}`,
        '-delay', '20', `xc:#ffffff${alpha === 255 ? '' : alpha.toString(16)}`,
        '-delay', '30', `xc:#000000${alpha === 255 ? '' : alpha.toString(16)}`,
        '-loop', String(plays), '-depth', '8', '-write', '/input.miff',
        '-quality', '100', '-define', 'heic:chroma=444', '/out.avif',
      ]);
      const movie = boxes(Buffer.from(await readFuseFile(fs, '/out.avif')))
        .find(box => box.type === 'moov');
      assert.ok(movie);
      const movieBoxes = boxes(movie.data);
      const movieHeader = movieBoxes.find(box => box.type === 'mvhd')!.data;
      assert.equal(movieHeader.readUInt32BE(movieHeader[0] === 1 ? 20 : 12), 100, 'movie timescale');
      const movieDuration = movieHeader[0] === 1 ? movieHeader.readBigUInt64BE(24) : BigInt(movieHeader.readUInt32BE(16));
      const tracks = movieBoxes.filter(box => box.type === 'trak');
      assert.equal(tracks.length, alpha === 255 ? 1 : 2);
      for (const track of tracks) {
        const children = boxes(track.data);
        const header = children.find(box => box.type === 'tkhd')!.data;
        const duration = header[0] === 1 ? header.readBigUInt64BE(28) : BigInt(header.readUInt32BE(20));
        assert.equal(duration, movieDuration);
        const edits = children.find(box => box.type === 'edts');
        if (plays === 1) {
          assert.equal(edits, undefined);
          assert.equal(duration, 60n);
        } else {
          assert.ok(edits, 'finite and infinite loops need an edit list on every track');
          const edit = boxes(edits.data).find(box => box.type === 'elst')!.data;
          assert.equal(edit.readUIntBE(1, 3), 1, 'edit list repeat flag');
          assert.equal(edit.readUInt32BE(4), 1, 'one repeated segment');
          const segment = edit[0] === 1 ? edit.readBigUInt64BE(8) : BigInt(edit.readUInt32BE(8));
          assert.equal(segment, 60n);
          const mediaTime = edit[0] === 1 ? edit.readBigInt64BE(16) : BigInt(edit.readInt32BE(12));
          assert.equal(mediaTime, 0n);
          assert.equal(edit.readUInt32BE(edit[0] === 1 ? 24 : 16), 0x10000, 'normal playback rate');
          if (plays === 0) assert.equal(duration, header[0] === 1 ? 0xffffffffffffffffn : 0xffffffffn);
          else assert.equal(duration, segment * BigInt(plays), 'independently decoded total plays');
        }
      }
      const metadata = await run(['identify', '-verbose', '/out.avif']);
      assert.deepEqual([...metadata.matchAll(/Delay: (\d+)x(\d+)/g)]
        .map(match => Number(match[1]) / Number(match[2])), [0.1, 0.2, 0.3]);
      await run(['/out.avif', '-depth', '8', 'rgba:/out.rgba']);
      await run(['/input.miff', '-coalesce', '-depth', '8', 'rgba:/expected.rgba']);
      const rgba = await readFuseFile(fs, '/out.rgba');
      assert.equal(rgba.length, 3 * 8 * 6 * 4);
      assert.deepEqual(rgba, await readFuseFile(fs, '/expected.rgba'));
    } finally { await fs.destroy(); }
  });
}
