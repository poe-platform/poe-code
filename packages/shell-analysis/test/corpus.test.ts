import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeShell } from '../src/index.js';
import { corpus } from './corpus.js';

test('the verification corpus contains 1,000 distinct shell programs', () => {
  assert.equal(corpus.length, 1000);
  assert.equal(new Set(corpus.map(example => example.source)).size, 1000);
});

for (const example of corpus) {
  test(example.name, async () => {
    const result = await analyzeShell(example.source, { availableCommands: example.tools });
    assert.deepEqual(result.tools, example.tools);
    assert.deepEqual(result.missing, []);
    assert.deepEqual(result.issues, []);
    assert.equal(result.complete, true);
  });
}
