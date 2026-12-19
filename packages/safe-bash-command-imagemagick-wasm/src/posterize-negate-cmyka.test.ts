import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Single CMYKA pixel [20, 80, 140, 200, 255]. Native palette conversion restores
// colormap alpha for CMYKA output while RGBA keeps the negated raster alpha.
const fixture = Buffer.from('aWQ9SW1hZ2VNYWdpY2sgdmVyc2lvbj0xLjAKY2xhc3M9RGlyZWN0Q2xhc3MgY29sb3JzPTAgbWF0dGU9VHJ1ZQpjb2x1bW5zPTEgcm93cz0xIGRlcHRoPTgKY29sb3JzcGFjZT1DTVlLIGNvbXByZXNzaW9uPU5vbmUKDAo6GhRQjMj/', 'base64');

const cases = [
  {"alpha": 255, "levels": 2, "options": [], "coder": "cmyka", "expected": [0, 0, 0, 255, 255]},
  {"alpha": 255, "levels": 2, "options": [], "coder": "rgba", "expected": [0, 0, 0, 255]},
  {"alpha": 255, "levels": 2, "options": ["-negate"], "coder": "cmyka", "expected": [0, 0, 0, 0, 255]},
  {"alpha": 255, "levels": 2, "options": ["-negate"], "coder": "rgba", "expected": [255, 255, 255, 0]},
  {"alpha": 255, "levels": 2, "options": ["-channel", "Alpha", "-negate"], "coder": "cmyka", "expected": [0, 0, 0, 255, 255]},
  {"alpha": 255, "levels": 2, "options": ["-channel", "Red", "-negate"], "coder": "cmyka", "expected": [0, 255, 255, 0, 255]},
  {"alpha": 85, "levels": 2, "options": [], "coder": "cmyka", "expected": [0, 0, 0, 255, 0]},
  {"alpha": 85, "levels": 2, "options": [], "coder": "rgba", "expected": [0, 0, 0, 0]},
  {"alpha": 85, "levels": 2, "options": ["-negate"], "coder": "cmyka", "expected": [0, 0, 0, 0, 0]},
  {"alpha": 85, "levels": 2, "options": ["-negate"], "coder": "rgba", "expected": [255, 255, 255, 255]},
  {"alpha": 85, "levels": 2, "options": ["-channel", "Alpha", "-negate"], "coder": "cmyka", "expected": [0, 0, 0, 255, 0]},
  {"alpha": 85, "levels": 2, "options": ["-channel", "Red", "-negate"], "coder": "cmyka", "expected": [0, 255, 255, 0, 0]},
  {"alpha": 85, "levels": 4, "options": ["-negate"], "coder": "cmyka", "expected": [64, 33, 0, 28, 85]},
  {"alpha": 85, "levels": 4, "options": ["-negate"], "coder": "rgba", "expected": [170, 198, 227, 170]},
  {"alpha": 85, "levels": 8, "options": ["-negate"], "coder": "cmyka", "expected": [35, 24, 0, 31, 73]},
  {"alpha": 85, "levels": 8, "options": ["-negate"], "coder": "rgba", "expected": [193, 203, 224, 182]},
  {"alpha": 85, "levels": 256, "options": ["-negate"], "coder": "cmyka", "expected": [29, 14, 0, 25, 85]},
  {"alpha": 85, "levels": 256, "options": ["-negate"], "coder": "rgba", "expected": [204, 217, 230, 170]},
];

for (const { alpha, levels, options, coder, expected } of cases) {
  test(`posterize ${levels}, alpha ${alpha}, ${options.join(' ')} to ${coder}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Uint8Array.from(fixture);
    input[input.length - 1] = alpha;
    let stderr = '';
    let stdout = '';
    try {
      await writeFuseFile(fs, '/in.miff', input);
      const result = await createMagickCommand().execute({
        command: 'magick',
        args: ['/in.miff', '+dither', '-posterize', String(levels), ...options,
          '-depth', '8', '-write', `${coder}:/out`, '-format', '%[colorspace]', 'info:'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(5000),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.equal(stdout, 'sRGB');
      assert.deepEqual([...await readFuseFile(fs, '/out')], expected);
      assert.deepEqual(await readFuseFile(fs, '/in.miff'), input);
    } finally { await fs.destroy(); }
  });
}
