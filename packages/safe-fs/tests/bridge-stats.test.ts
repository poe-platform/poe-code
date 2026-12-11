import { expect, it } from 'vitest';
import { bridgeStats } from '../src/bridge/stats.js';

for (const field of ['atime', 'mtime', 'ctime', 'birthtime'] as const) {
  it.each([
    [1796959311210000000n, 1796959311210, 1796959311210],
    [-1796959311210000000n, -1796959311210, -1796959311210],
    [1796959311210750000n, 1796959311210.75, 1796959311210],
    [-1796959311210750000n, -1796959311210.75, -1796959311210],
    [1796959311209999999n, 1796959311210, 1796959311209],
    [-1796959311209999999n, -1796959311210, -1796959311209],
    [123456789n, 123.456789, 123],
    [-123456789n, -123.456789, -123],
    [999999n, 0.999999, 0],
    [-999999n, -0.999999, 0],
  ])(`preserves ${field} milliseconds and truncates its Date from %s ns`, (ns, ms, dateMs) => {
    const stat = bridgeStats({ type: 'file', size: 0n, [`${field}Ns`]: ns });
    expect(stat[field].getTime()).toBe(dateMs);
    expect(stat[`${field}Ms`]).toBe(ms);
  });
}

it('defaults absent timestamps to the epoch', () => {
  const stat = bridgeStats({ type: 'file', size: 0n });
  for (const field of ['atime', 'mtime', 'ctime', 'birthtime'] as const) {
    expect(stat[field].getTime()).toBe(0);
    expect(stat[`${field}Ms`]).toBe(0);
  }
});

it('defaults birthtime to ctime while respecting an explicit epoch birthtime', () => {
  const attr = { type: 'file' as const, size: 0n, ctimeNs: 1796959311210750000n };
  const fallback = bridgeStats(attr);
  expect(fallback.birthtime.getTime()).toBe(1796959311210);
  expect(fallback.birthtimeMs).toBe(1796959311210.75);
  const explicit = bridgeStats({ ...attr, birthtimeNs: 0n });
  expect(explicit.birthtime.getTime()).toBe(0);
  expect(explicit.birthtimeMs).toBe(0);
});
