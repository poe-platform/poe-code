import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile, statFusePath } from '@poe-code/safe-fs/runtime-core';
import { createTesseractCommand } from './index.js';

const image = await readFile(new URL('../../tesseract-rust/tests/fixtures/english.png', import.meta.url));

test('absent DPI reaches native estimation and explicit DPI overrides it without extra artifacts', async () => {
  for (const dpi of [undefined, '150', '0']) {
    const fs = createMemoryFuseFileSystem();
    try {
      let stdout = '', stderr = '';
      const result = await createTesseractCommand().execute({
        command: 'tesseract', args: ['stdin', 'result', 'hocr', ...(dpi === undefined ? [] : ['--dpi', dpi])],
        fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(image),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, dpi === '0' ? 1 : 0, stderr);
      assert.equal(stdout, '');
      if (dpi === '0') {
        assert.ok(stderr.includes('DPI must be positive'), stderr);
        await assert.rejects(statFusePath(fs, '/result.hocr'));
      } else {
        assert.equal(stderr, dpi === undefined ? 'Estimating resolution as 720\n' : '');
        const hocr = new TextDecoder().decode(await readFuseFile(fs, '/result.hocr'));
        const resolution = dpi ?? '70';
        assert.ok(hocr.includes(`scan_res ${resolution} ${resolution}`), hocr);
        assert.ok(hocr.includes('HELLO'));
      }
      await assert.rejects(statFusePath(fs, '/result.txt'));
    } finally { await fs.destroy(); }
  }
});
