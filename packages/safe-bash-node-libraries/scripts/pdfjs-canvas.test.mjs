import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Bitmap } from 'pureimage/dist/bitmap.js';
import { createCanvas, DOMMatrix } from './pdfjs-canvas.mjs';

// Recorded nearest-neighbor pixels from @napi-rs/canvas 1.2.1. Each cell is 20×20.
const colors = [0xff0000ff, 0x00ff00ff, 0x0000ffff, 0xffff00ff, 0xff00ffff, 0x00ffffff];
for (const [name, matrix, left, rows] of [
  ['scale', [20, 0, 0, 20, 20, 20], 20, [[0, 1, 2], [3, 4, 5]]],
  ['90 degrees', [0, 20, -20, 0, 80, 20], 40, [[3, 0], [4, 1], [5, 2]]],
  ['180 degrees', [-20, 0, 0, -20, 80, 60], 20, [[5, 4, 3], [2, 1, 0]]],
  ['270 degrees', [0, -20, 20, 0, 20, 80], 20, [[2, 5], [1, 4], [0, 3]]],
]) {
  for (const resolution of [1, 2, 10]) {
    test(`drawImage preserves all pixel cells under ${name} at ${3 * resolution}×${2 * resolution}`, () => {
      const source = createCanvas(3 * resolution, 2 * resolution);
      for (let y = 0; y < source.height; y++) {
        for (let x = 0; x < source.width; x++) {
          source.setPixelRGBA(x, y, colors[Math.floor(y / resolution) * 3 + Math.floor(x / resolution)]);
        }
      }
      const canvas = createCanvas(120, 100), context = canvas.getContext('2d');
      context.fillStyle = 'white';
      context.fillRect(0, 0, 120, 100);
      context.imageSmoothingEnabled = false;
      context.setTransform(...matrix.map((value, index) => index < 4 ? value / resolution : value));
      context.drawImage(source, 0, 0);
      for (let y = 0; y < 100; y++) {
        for (let x = 0; x < 120; x++) {
          const cell = rows[Math.floor((y - 20) / 20)]?.[Math.floor((x - left) / 20)];
          assert.equal(canvas.getPixelRGBA(x, y), cell === undefined ? 0xffffffff : colors[cell], `pixel ${x},${y}`);
        }
      }
    });
  }
}

test('drawImage maps cropped source rectangles and fractional destination bounds', () => {
  const source = createCanvas(3, 2);
  colors.forEach((color, index) => source.setPixelRGBA(index % 3, Math.floor(index / 3), color));
  const canvas = createCanvas(8, 5), context = canvas.getContext('2d');
  context.setTransform(2, 0, 0, 2, 0.25, 0.25);
  context.drawImage(source, 1, 0, 2, 2, 0, 0, 3, 2);
  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 8; x++) {
      const expected = y >= 4 || x >= 6 ? 0 : colors[(y < 2 ? 0 : 3) + (x < 3 ? 1 : 2)];
      assert.equal(canvas.getPixelRGBA(x, y), expected, `pixel ${x},${y}`);
    }
  }
});

for (const [operation, expected] of [
  ['source-over', 0x4000bfff], ['multiply', 0x0000bfff], ['destination-in', 0x0000ff40],
]) {
  test(`transformed RGBA image preserves clipping, global alpha, and ${operation}`, () => {
    const source = createCanvas(1, 1);
    source.setPixelRGBA(0, 0, 0xff000080);
    const canvas = createCanvas(8, 8), context = canvas.getContext('2d');
    context.fillStyle = 'blue';
    context.fillRect(0, 0, 8, 8);
    context.beginPath();
    context.rect(2, 2, 3, 4);
    context.clip();
    context.globalAlpha = 0.5;
    context.globalCompositeOperation = operation;
    context.setTransform(0, 4, -4, 0, 6, 2);
    context.drawImage(source, 0, 0);
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        assert.equal(canvas.getPixelRGBA(x, y), x >= 2 && x < 5 && y >= 2 && y < 6 ? expected : 0x0000ffff);
      }
    }
  });
}

test('image sampling clips to the canvas and source and skips empty or singular draws', () => {
  const source = createCanvas(1, 1);
  source.setPixelRGBA(0, 0, 0xff0000ff);
  const canvas = createCanvas(2, 2), context = canvas.getContext('2d');
  context.drawImage(source, -1, -1, 2, 2, 0, 0, 2, 2);
  assert.deepEqual(Array.from(canvas.data), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 0, 0, 255]);
  context.drawImage(source, 0, 0, 0, 1);
  context.setTransform(0, 0, 0, 0, 0, 0);
  context.drawImage(source, 0, 0);
  assert.equal(canvas.getPixelRGBA(0, 0), 0);
  context.setTransform(1e10, 0, 0, 1e10, -1, -1);
  context.drawImage(source, 0, 0);
  for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) assert.equal(canvas.getPixelRGBA(x, y), 0xff0000ff);
});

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
