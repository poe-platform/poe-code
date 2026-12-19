// Adapted from libwebp random_utils. Copyright 2013 Google Inc. All Rights Reserved.
// BSD license: ../../../LICENSE.webp.

/** Deterministic rounding noise, centered on 128, with libwebp's quality-dependent amplitude. */
export function createDither(amplitude: number): () => number {
  const table = new Uint32Array([
  0x0de15230, 0x03b31886, 0x775faccb, 0x1c88626a, 0x68385c55, 0x14b3b828,
  0x4a85fef8, 0x49ddb84b, 0x64fcf397, 0x5c550289, 0x4a290000, 0x0d7ec1da,
  0x5940b7ab, 0x5492577d, 0x4e19ca72, 0x38d38c69, 0x0c01ee65, 0x32a1755f,
  0x5437f652, 0x5abb2c32, 0x0faa57b1, 0x73f533e7, 0x685feeda, 0x7563cce2,
  0x6e990e83, 0x4730a7ed, 0x4fc0d9c6, 0x496b153c, 0x4f1403fa, 0x541afb0c,
  0x73990b32, 0x26d7cb1c, 0x6fcc3706, 0x2cbb77d8, 0x75762f2a, 0x6425ccdd,
  0x24b35461, 0x0a7d8715, 0x220414a8, 0x141ebf67, 0x56b41583, 0x73e502e3,
  0x44cab16f, 0x28264d42, 0x73baaefb, 0x0a50ebed, 0x1d6ab6fb, 0x0d3ad40b,
  0x35db3b68, 0x2b081e83, 0x77ce6b95, 0x5181e5f0, 0x78853bbc, 0x009f9494,
  0x27e5ed3c
  ]);
  const amp = Math.floor(256 * amplitude);
  let first = 0, second = 31;
  return () => {
    const diff = (table[first]! - table[second]!) & 0x7fffffff;
    table[first] = diff;
    first = (first + 1) % table.length;
    second = (second + 1) % table.length;
    return ((((diff << 1) >> 24) * amp) >> 8) + 128;
  };
}
