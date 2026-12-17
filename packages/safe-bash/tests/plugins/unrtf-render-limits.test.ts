import assert from 'node:assert/strict';
import test from 'node:test';
import { renderRtf, renderRtfSync } from '../../src/commands/unrtf/index.js';

test('bundled unrtf enforces output quotas through both public render entry points', async () => {
  const input = new TextEncoder().encode('{\\rtf1 X}');
  const options = { format: 'html', signal: new AbortController().signal, limits: { outputBytes: 0 } };
  const failure = { code: 'E_LIMIT', resource: 'outputBytes', status: 1 };
  assert.throws(() => renderRtfSync(input, options), failure);
  async function* source() { yield input; }
  await assert.rejects(() => renderRtf(source(), options).next(), failure);
  const expected = '<!DOCTYPE html><html><body><p>X</p></body></html>';
  options.limits.outputBytes = new TextEncoder().encode(expected).length;
  assert.equal(renderRtfSync(input, options), expected);
});
