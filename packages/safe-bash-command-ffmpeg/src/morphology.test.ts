import assert from 'node:assert/strict';
import {it} from 'node:test';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {MediaBudgetTracker} from '@poe-code/mp4-ast';
import {morphologyPlane} from './morphology.js';
import {deflate} from './deflate.js';
import {inflate} from './inflate.js';
import {erosion} from './erosion.js';
import {dilation} from './dilation.js';

const filters = {deflate, inflate, erosion, dilation};
for (const line of readFileSync(new URL('../tests/fixtures/morphology.txt', import.meta.url), 'utf8').trim().split('\n').filter(line => !line.startsWith('#'))) {
  const [name, w, h, threshold, mask, source, expected] = line.split(' ') as [keyof typeof filters, string, string, string, string, string, string];
  it(`Rust morphology matches native ${name}, threshold=${threshold}, mask=${mask}`, async () => {
    const input = Buffer.from(source, 'hex'), output = new Uint8Array(input.length);
    await morphologyPlane(input, output, {width: Number(w), height: Number(h), offset: 0,
      format: 0, operation: name, threshold: Number(threshold), coordinates: Number(mask)}, new MediaBudgetTracker());
    assert.equal(Buffer.from(output).toString('hex'), expected);
    assert.equal(input.toString('hex'), source);
  });
}

for (const line of readFileSync(new URL('../tests/fixtures/morphology-legacy.txt', import.meta.url), 'utf8').trim().split('\n').filter(line => !line.startsWith('#'))) {
  const [name, w, h, expected] = line.split(' ') as [keyof typeof filters, string, string, string];
  it(`preserves ${name} samples and alpha across ${w}x${h} tile boundaries`, async () => {
    const width = Number(w), height = Number(h), data = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      const value = (i * 37 + i * i) % 251;
      data.set([value, value, value, i % 256], i * 4);
    }
    const frame = {data, width, height, ptsSeconds: 1, durationSeconds: 0.25, keyframe: true};
    const [output] = await filters[name]([frame], 'threshold0=23', 'gray', new MediaBudgetTracker());
    assert.equal(createHash('sha256').update(output!.data).digest('hex'), expected);
  });
}

it('releases bounded transfer memory after cancellation between tiles', async () => {
  const controller = new AbortController(), budget = new MediaBudgetTracker();
  const width = 8193, input = new Uint8Array(width).fill(17), output = new Uint8Array(width);
  let held = 0, peak = 0, checks = 0;
  budget.allocateMemory = bytes => {held += bytes; peak = Math.max(peak, held);};
  budget.releaseMemory = bytes => {held -= bytes;};
  budget.checkCpu = () => {if (++checks === 2) controller.abort(new Error('stop between tiles'));};
  await assert.rejects(morphologyPlane(input, output, {width, height: 1, offset: 0, format: 0,
    operation: 'dilation', threshold: 65535}, budget, controller.signal), /stop between tiles/);
  assert.equal(held, 0); assert.ok(peak <= 16408);
  assert.deepEqual(input, new Uint8Array(width).fill(17));
  assert.equal(output.at(-1), 0);
});

it('rejects a plane outside its admitted byte view before touching output', async () => {
  const output = new Uint8Array(4).fill(99), budget = new MediaBudgetTracker();
  await assert.rejects(morphologyPlane(new Uint8Array(3), output, {width: 2, height: 2,
    offset: 0, format: 0, operation: 'deflate', threshold: 65535}, budget), /plane span/);
  assert.deepEqual(output, new Uint8Array(4).fill(99));
});

for (const format of [3, 4] as const) it(`preserves 16-bit samples and offset views across tiles, format ${format}`, async () => {
  const width = 2051, input = new Uint8Array(width * 2 + 6).fill(91);
  const output = new Uint8Array(input.length).fill(77), littleEndian = format === 3;
  const samples = new DataView(input.buffer, 3, width * 2);
  for (let x = 0; x < width; x++) samples.setUint16(x * 2, x % 2 ? 65535 : 0, littleEndian);
  const budget = new MediaBudgetTracker();
  await morphologyPlane(input.subarray(1, -1), output.subarray(1, -1), {width, height: 1,
    offset: 2, format, operation: 'dilation', threshold: 65535}, budget);
  assert.deepEqual(output.subarray(3, -3), new Uint8Array(width * 2).fill(255));
  assert.deepEqual([...output.subarray(0, 3), ...output.subarray(-3)], [77, 77, 77, 77, 77, 77]);
});

it('keeps concurrently yielding operations independent and releases scratch after CPU failure', async () => {
  const width = 8193, outputs = [new Uint8Array(width), new Uint8Array(width)];
  await Promise.all(outputs.map(async (output, i) => {
    const value = 19 + i * 100;
    await morphologyPlane(new Uint8Array(width).fill(value), output, {width, height: 1,
      offset: 0, format: 0, ...(i === 0 ? {operation: 'erosion' as const, threshold: 65535}
        : {operation: 'sobel' as const, scale: 0.25, delta: 7})}, new MediaBudgetTracker());
    assert.deepEqual(output, new Uint8Array(width).fill(i === 0 ? value : 7));
  }));
  const budget = new MediaBudgetTracker(), failure = new Error('CPU exhausted');
  let held = 0, checks = 0;
  budget.allocateMemory = bytes => { held += bytes; };
  budget.releaseMemory = bytes => { held -= bytes; };
  budget.checkCpu = () => { if (++checks === 2) throw failure; };
  await assert.rejects(morphologyPlane(new Uint8Array(width), outputs[0]!, {width, height: 1,
    offset: 0, format: 0, operation: 'inflate', threshold: 65535}, budget), error => error === failure);
  assert.equal(held, 0);
});
