import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const osd = 'Page number: 0\nOrientation in degrees: 0\nRotate: 0\nOrientation confidence: 9.77\nScript: Latin\nScript confidence: 14.44\n';

for (const modes of [[0], [0, 6, 2, 0, 6]]) {
  test(`orientation keeps native stderr empty across modes ${modes}`, () => {
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { readFile } from 'node:fs/promises';
      import { recognize } from './dist/index.js';
      const results = [];
      for (const psm of ${JSON.stringify(modes)}) {
        const image = await readFile('./tests/fixtures/' + (psm === 0 ? 'orientation' : 'english') + '.png');
        const result = await recognize(image, { psm, ...(psm === 2 ? { dpi: 300 } : {}) });
        results.push({ text: result.text, diagnostics: result.diagnostics,
          artifacts: result.artifacts.map(item => ({ extension: item.extension, text: Buffer.from(item.data).toString() })) });
      }
      process.stdout.write(JSON.stringify(results));
    `], { cwd: new URL('../', import.meta.url), encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    const results = JSON.parse(child.stdout);
    for (const [index, psm] of modes.entries()) {
      const result = results[index];
      if (psm === 0) {
        assert.equal(result.text, osd);
        assert.deepEqual(result.artifacts, [{ extension: 'osd', text: osd }]);
        assert.equal(result.diagnostics, '');
      } else if (psm === 6) {
        assert.equal(result.text, 'HELLO WORLD 12345\n');
        assert.equal(result.diagnostics, '');
      } else {
        assert.equal(result.text, '');
        assert.match(result.diagnostics, /^Orientation: 0\n/);
      }
    }
    assert.equal(child.stderr, '');
  });
}
