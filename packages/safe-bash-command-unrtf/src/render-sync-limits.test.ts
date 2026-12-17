import assert from 'node:assert/strict';
import test from 'node:test';
import { renderRtf, renderRtfSync, UnrtfError, type UnrtfRenderOptions } from './index.js';
import { Budget } from './contracts.js';

const encode = (text: string) => new TextEncoder().encode(text);

test('both public renderers reject a zero HTML output budget before producing output', async () => {
  const options = { format: 'html', signal: new AbortController().signal, limits: { outputBytes: 0 } };
  const failure = { code: 'E_LIMIT', resource: 'outputBytes', status: 1, offset: 0 };
  async function* source() { yield encode('{\\rtf1 X}'); }
  const stream = renderRtf(source(), options);
  await assert.rejects(() => stream.next(), failure);
  assert.throws(() => renderRtfSync(encode('{\\rtf1 X}'), options), failure);
});

test('sync output limits count UTF-8, escaped markup and table boundaries exactly', () => {
  const input = encode('{\\rtf1\\uc0 \\u233\\u-10179\\u-8704<&\\trowd X\\cell\\row}');
  for (const [format, expected] of [
    ['text', 'é😀<&X\t\n'],
    ['html', '<!DOCTYPE html><html><body><p>é😀&lt;&amp;</p><table><tbody><tr><td>X</td></tr></tbody></table></body></html>'],
  ] as const) {
    const options = { format, signal: new AbortController().signal, limits: { outputBytes: encode(expected).length } };
    assert.equal(renderRtfSync(input, options), expected);
    options.limits.outputBytes--;
    assert.throws(() => renderRtfSync(input, options), { code: 'E_LIMIT', resource: 'outputBytes', status: 1 });
  }
});

test('sync renderers account for retained output and release all ownership on every exit', () => {
  for (const profile of ['standards-strict', 'gnu-0.21.10'] as const) {
    for (const format of ['text', 'html']) {
      for (const mode of ['success', 'parse', 'output', 'retained', 'work', 'cancel'] as const) {
        const controller = new AbortController();
        const options: UnrtfRenderOptions = {
          profile, format, signal: controller.signal,
          limits: { retainedBytes: mode === 'retained' ? 2500 : 20000, outputBytes: mode === 'output' ? (format === 'html' ? 40 : 1) : 20000, work: mode === 'work' ? 30 : 20000 },
        };
        const budget = new Budget(options);
        let retained = 0;
        const charge = budget.charge.bind(budget), release = budget.release.bind(budget);
        budget.charge = (resource, value, offset) => {
          charge(resource, value, offset);
          if (resource === 'retainedBytes') retained += value;
          if (mode === 'cancel' && resource === 'decodedBytes') controller.abort();
        };
        budget.release = (resource, value) => {
          release(resource, value);
          if (resource === 'retainedBytes') retained -= value;
        };
        const input = mode === 'retained'
          ? '{\\rtf1 ' + '&'.repeat(1000) + '}'
          : '{\\rtf1{\\fonttbl{\\f0 Arial;}}\\f0{\\b XY' + (mode === 'parse' ? '\\cf9' : '}}');
        const context = `${profile} ${format} ${mode}`;
        if (mode === 'success') assert.ok(renderRtfSync(encode(input), options, budget).includes('X'), context);
        else assert.throws(() => renderRtfSync(encode(input), options, budget), (error: unknown) => {
          assert.ok(error instanceof UnrtfError, context);
          assert.equal(error.status, 1, context);
          assert.equal(error.code, mode === 'parse' ? 'E_PARSE' : mode === 'cancel' ? 'E_CANCELLED' : 'E_LIMIT', context);
          if (mode === 'retained') assert.equal(error.resource, 'retainedBytes', context);
          return true;
        }, context);
        assert.equal(retained, 0, context);
      }
    }
  }
});
