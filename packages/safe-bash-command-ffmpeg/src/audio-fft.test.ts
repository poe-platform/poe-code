import assert from "node:assert/strict";
import { it } from "node:test";
import { splitRadixTransform, transform } from "./audio-fft.js";

for (const size of [4, 16, 64, 256]) {
  it(`matches complex DFT bins and reconstructs ${size} split-radix samples`, () => {
    const real = Float32Array.from({ length: size }, (_, i) => Math.sin(i * 0.31));
    const imaginary = Float32Array.from({ length: size }, (_, i) => Math.cos(i * 0.27));
    const originalReal = real.slice(), originalImaginary = imaginary.slice();
    const workspace = new Float32Array(2 * size);
    splitRadixTransform(real, imaginary, false, workspace);
    for (const k of [0, 1, size / 2, size - 1]) {
      let expectedReal = 0, expectedImaginary = 0;
      for (let i = 0; i < size; i++) {
        const angle = -2 * Math.PI * k * i / size;
        expectedReal += originalReal[i]! * Math.cos(angle) - originalImaginary[i]! * Math.sin(angle);
        expectedImaginary += originalReal[i]! * Math.sin(angle) + originalImaginary[i]! * Math.cos(angle);
      }
      assert.ok(Math.abs(real[k]! - expectedReal) < 1e-5, `real bin ${k}`);
      assert.ok(Math.abs(imaginary[k]! - expectedImaginary) < 1e-5, `imaginary bin ${k}`);
    }
    splitRadixTransform(real, imaginary, true, workspace);
    for (let i = 0; i < size; i++) {
      assert.ok(Math.abs(real[i]! / size - originalReal[i]!) < 1e-6, `real sample ${i}`);
      assert.ok(Math.abs(imaginary[i]! / size - originalImaginary[i]!) < 1e-6, `imaginary sample ${i}`);
    }
  });
}

for (const size of [16, 64, 256]) for (const inverse of [false, true]) {
  it(`preserves exact quadrants and small signals for ${size} samples, inverse=${inverse}`, () => {
    for (const quarter of [0, 1, 2, 3]) {
      const real = new Float64Array(size), imaginary = new Float64Array(size);
      real[quarter * size / 4] = 1;
      transform(real, imaginary, inverse);
      for (let bin = 0; bin < size; bin++) {
        const quadrant = (quarter * bin) % 4;
        assert.ok(real[bin] === [1, 0, -1, 0][quadrant], `real bin ${bin}, quarter ${quarter}`);
        assert.ok(imaginary[bin] === [0, inverse ? 1 : -1, 0, inverse ? -1 : 1][quadrant],
          `imaginary bin ${bin}, quarter ${quarter}`);
      }
    }
    const real = new Float64Array(size), imaginary = new Float64Array(size);
    real[0] = 1e-30;
    real[size / 4] = 1;
    transform(real, imaginary, inverse);
    assert.equal(real[1], 1e-30);
    assert.equal(imaginary[1], inverse ? 1 : -1);
  });
}

for (const size of [12, 20, 28, 36, 1028, 1536]) {
  it(`transforms ${size} complex samples and reuses scratch for the inverse`, () => {
    const real = Float64Array.from({ length: size }, (_, i) => Math.sin(i * 0.31));
    const imaginary = Float64Array.from({ length: size }, (_, i) => Math.cos(i * 0.27));
    const originalReal = real.slice(), originalImaginary = imaginary.slice();
    const workspace = new Float64Array(4 * 2 ** Math.ceil(Math.log2(2 * size - 1)));
    transform(real, imaginary, false, workspace);
    // Compare independent DFT bins, including DC, Nyquist and negative frequencies.
    for (const k of [0, 1, size / 2, size - 1]) {
      let expectedReal = 0, expectedImaginary = 0;
      for (let i = 0; i < size; i++) {
        const angle = -2 * Math.PI * k * i / size;
        expectedReal += originalReal[i]! * Math.cos(angle) - originalImaginary[i]! * Math.sin(angle);
        expectedImaginary += originalReal[i]! * Math.sin(angle) + originalImaginary[i]! * Math.cos(angle);
      }
      assert.ok(Math.abs(real[k]! - expectedReal) < 1e-8, `real bin ${k}`);
      assert.ok(Math.abs(imaginary[k]! - expectedImaginary) < 1e-8, `imaginary bin ${k}`);
    }
    transform(real, imaginary, true, workspace);
    for (let i = 0; i < size; i++) {
      assert.ok(Math.abs(real[i]! / size - originalReal[i]!) < 1e-10, `real sample ${i}`);
      assert.ok(Math.abs(imaginary[i]! / size - originalImaginary[i]!) < 1e-10, `imaginary sample ${i}`);
    }
  });
}

for (const ArrayType of [Float32Array, Float64Array]) {
  it(`retains ${ArrayType.name} precision through butterfly sums`, () => {
    const real = new ArrayType(16), imaginary = new ArrayType(16);
    real[0] = 0.125;
    real[1] = -0.125;
    real[8] = 2 ** -28;
    transform(real, imaginary);
    assert.equal(real[0], ArrayType === Float32Array ? 0 : 2 ** -28);
    assert.equal(imaginary[0], 0);
  });
}
