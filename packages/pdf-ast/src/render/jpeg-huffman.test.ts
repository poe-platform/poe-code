import { expect, it } from "vitest";
import { optimizedHuffmanTable } from "./jpeg-huffman.js";

it.each(["single", "uniform", "skewed"])("builds bounded prefix codes with no all-ones code for %s frequencies", kind => {
  const frequencies = new Float64Array(256);
  if (kind === "single") frequencies[0] = 100;
  else if (kind === "uniform") frequencies.fill(1);
  else {
    frequencies[0] = frequencies[1] = 1;
    for (let i = 2; i < 40; i++) frequencies[i] = frequencies[i - 1]! + frequencies[i - 2]!;
  }
  const { counts, values } = optimizedHuffmanTable(frequencies);
  expect([...values].sort((a, b) => a - b)).toEqual([...frequencies.keys()].filter(i => frequencies[i]));
  expect(new Set(values).size).toBe(values.length);
  let code = 0, offset = 0;
  for (let length = 1; length <= 16; length++) {
    for (let i = 0; i < counts[length - 1]!; i++) { expect(code++).toBeLessThan(2 ** length - 1); offset++; }
    code *= 2;
  }
  expect(offset).toBe(values.length);
  if (kind === "skewed") expect(counts[15]).toBeGreaterThan(0);
});
