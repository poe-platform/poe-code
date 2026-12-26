import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Bitmap } from 'pureimage/dist/bitmap.js';
import { createCanvas, DOMMatrix } from './pdfjs-canvas.mjs';

test('canvas starts transparent without painting discarded opaque pixels', t => {
  const setPixel = t.mock.method(Bitmap.prototype, 'setPixelRGBA');
  const canvas = createCanvas(3, 2);
  assert.deepEqual(canvas.data, new Uint8Array(24));
  assert.equal(setPixel.mock.callCount(), 0);
});

test('canvas retains zero, fractional, and invalid dimension behavior', () => {
  for (const [width, height] of [[0, 0], [0, 3], [3, 0], [0.5, 2.5], [3.9, 2.9]]) {
    const canvas = createCanvas(width, height);
    assert.equal(canvas.width, Math.floor(width));
    assert.equal(canvas.height, Math.floor(height));
    assert.deepEqual(canvas.data, new Uint8Array(Math.floor(width) * Math.floor(height) * 4));
  }
  for (const invalid of [-1, -0.5, NaN, Infinity, -Infinity, '2', null, undefined]) {
    for (const dimensions of [[invalid, 2], [2, invalid]]) {
      assert.throws(() => createCanvas(...dimensions), { name: 'RangeError', message: 'Invalid canvas dimensions' });
    }
  }
});

test('canvas owns a stable context with default state and working transforms', () => {
  const canvas = createCanvas(3, 2);
  const context = canvas.getContext('2d');
  assert.equal(context.canvas, canvas);
  assert.equal(canvas.getContext('2d'), context);
  assert.equal(context.fillStyle, '#000000');
  assert.equal(context.strokeStyle, '#000000');
  assert.equal(context.globalAlpha, 1);
  assert.equal(context.lineWidth, 1);
  assert.deepEqual(context.getTransform(), new DOMMatrix());
  context.save();
  context.translate(1, 0);
  context.fillStyle = '#ff0000';
  context.fillRect(0, 0, 1, 1);
  assert.equal(canvas.getPixelRGBA(1, 0), 0xff0000ff);
  assert.equal(canvas.getPixelRGBA(0, 0), 0);
  context.restore();
  assert.equal(context.fillStyle, '#000000');
  assert.deepEqual(context.getTransform(), new DOMMatrix());
});

test('resizing clears pixels and saved state while retaining the context', () => {
  const canvas = createCanvas(3, 2);
  const context = canvas.getContext('2d');
  for (const [dimension, value] of [['width', 4], ['height', 3], ['height', 3]]) {
    context.fillStyle = '#ff0000';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.translate(1, 1);
    context.globalAlpha = 0.5;
    context.lineWidth = 4;
    context.save();
    canvas[dimension] = value;
    assert.equal(canvas[dimension], value);
    assert.equal(canvas.getContext('2d'), context);
    assert.equal(context.canvas, canvas);
    assert.deepEqual(canvas.data, new Uint8Array(canvas.width * canvas.height * 4));
    context.restore();
    assert.equal(context.fillStyle, '#000000');
    assert.equal(context.globalAlpha, 1);
    assert.equal(context.lineWidth, 1);
    assert.deepEqual(context.getTransform(), new DOMMatrix());
    context.fillRect(0, 0, 1, 1);
    assert.equal(canvas.getPixelRGBA(0, 0), 0x000000ff);
  }
});
