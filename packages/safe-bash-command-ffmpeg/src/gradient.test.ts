import assert from 'node:assert/strict';
import {it} from 'node:test';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {MediaBudgetTracker} from '@poe-code/mp4-ast';
import {morphologyPlane} from './morphology.js';
import {sobel} from './sobel.js';
import {prewitt} from './prewitt.js';
import {roberts} from './roberts.js';
import {kirsch} from './kirsch.js';

const filters = {sobel, prewitt, roberts, kirsch};
for (const line of readFileSync(new URL('../tests/fixtures/gradient.txt', import.meta.url), 'utf8').trim().split('\n').filter(line => !line.startsWith('#'))) {
  const [operation, w, h, scale, delta, source, expected] = line.split(' ') as [keyof typeof filters, string, string, string, string, string, string];
  it(`matches native scalar ${operation}, ${w}x${h}, scale=${scale}, delta=${delta}`, async () => {
    const input = Buffer.from(source, 'hex'), output = new Uint8Array(input.length);
    await morphologyPlane(input, output, {width: Number(w), height: Number(h), offset: 0, format: 0,
      operation, scale: Number(scale), delta: Number(delta)}, new MediaBudgetTracker());
    assert.equal(Buffer.from(output).toString('hex'), expected);
    assert.equal(input.toString('hex'), source);
  });
}

for (const line of readFileSync(new URL('../tests/fixtures/gradient-legacy.txt', import.meta.url), 'utf8').trim().split('\n').filter(line => !line.startsWith('#'))) {
  const [name, w, h, scale, delta, expected] = line.split(' ') as [keyof typeof filters, string, string, string, string, string];
  it(`preserves ${name} ${w}x${h} samples and alpha, scale=${scale}, delta=${delta}`, async () => {
    const width = Number(w), height = Number(h), data = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      const v = (i * 37 + i * i) % 251;
      data.set([v, v, v, i % 256], i * 4);
    }
    const [output] = await filters[name]([{data, width, height, ptsSeconds: 0, durationSeconds: 1, keyframe: true}],
      `scale=${scale}:delta=${delta}`, 'gray', new MediaBudgetTracker());
    assert.equal(createHash('sha256').update(output!.data).digest('hex'), expected);
  });
}

it('keeps Sobel alpha and clamps a single pixel after scale and delta', async () => {
  const data = Uint8Array.from([77,77,77,19]);
  for (const [delta, expected] of [[17.75,17], [-17.75,0], [300,255]]) {
    const [output] = await sobel([{data, width: 1, height: 1, ptsSeconds: 0, durationSeconds: 1, keyframe: true}],
      `scale=65535:delta=${delta}`, 'gray', new MediaBudgetTracker());
    assert.deepEqual(output!.data, Uint8Array.from([expected!, expected!, expected!, 19]));
  }
});
