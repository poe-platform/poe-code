import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

for (const endian of ['MSB', 'LSB']) {
  for (const [channels, depths] of [[3, [8, 16, 32]], [1, [10, 12]], [4, [10, 12]]] as const) {
    for (const depth of depths) for (const width of [3, 8]) {
      test(`DPX file size: ${channels} channels, ${depth} bits, width ${width}, ${endian}`, async () => {
        const height = 3;
        const input = Buffer.concat([
          Buffer.from(`P7\nWIDTH ${width}\nHEIGHT ${height}\nDEPTH ${channels}\nMAXVAL 255\nTUPLTYPE ${channels === 1 ? 'GRAYSCALE' : channels === 3 ? 'RGB' : 'RGB_ALPHA'}\nENDHDR\n`),
          Buffer.from(Array.from({ length: width * height * channels }, (_, i) => (i * 37 + 19) % 256)),
        ]);
        const fs = createMemoryFuseFileSystem();
        try {
          await writeFuseFile(fs, '/input.pam', input);
          let stderr = '';
          const stdout: Uint8Array[] = [];
          const result = await createMagickCommand().execute({
            command: 'magick', args: ['/input.pam', '-depth', String(depth), '-endian', endian,
              ...(depth === 32 ? ['-define', 'quantum:format=floating-point'] : []),
              '-write', '/out.dpx', 'dpx:-'],
            fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
            stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, '');
          assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.pam')), input);
          for (const output of [Buffer.from(await readFuseFile(fs, '/out.dpx')), Buffer.concat(stdout)]) {
            assert.equal(output.toString('ascii', 0, 4), endian === 'LSB' ? 'XPDS' : 'SDPX');
            const header = new DataView(output.buffer, output.byteOffset, output.byteLength);
            const little = endian === 'LSB';
            assert.equal(header.getUint32(772, little), width);
            assert.equal(header.getUint32(776, little), height);
            assert.equal(header.getUint8(800), channels === 1 ? 6 : channels === 3 ? 50 : 51);
            assert.equal(header.getUint8(803), depth);
            assert.ok(output.length > header.getUint32(4, little));
            assert.equal(header.getUint32(16, little), output.length);
          }
        } finally { await fs.destroy(); }
      });
    }
  }
}
