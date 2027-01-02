import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {renderVega} from '../dist/index.js';

const cases = JSON.parse(await readFile(new URL('./area-second-edge-reference.json', import.meta.url), 'utf8'));

test('area second edges use derived extents and retain invalid-path boundaries', async () => {
  for (const {name, spec, path, error} of cases) {
    if (error) {
      await assert.rejects(renderVega(spec), {message: error}, name);
    } else {
      const svg = new TextDecoder().decode(await renderVega(spec));
      assert.ok(svg.includes(`d="${path}"`), name);
    }
  }
});
