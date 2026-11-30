import { expect, it } from "vitest";
import { idctScaledBlock } from "./jpeg.js";

for (const step of [8, 4, 2] as const) {
  for (const axis of ["horizontal", "vertical"] as const) {
    it(`preserves ${axis}-only AC variation at block size ${step}`, () => {
      const coefficients = new Int32Array(64);
      coefficients[0] = 100;
      coefficients[axis === "horizontal" ? 1 : 2] = 40;
      const output = new Uint8Array(step * step);
      idctScaledBlock(coefficients, new Uint16Array(64).fill(1), output, 2, step);
      expect(output[0]).toBeGreaterThan(output[output.length - 1]!);
      for (let y = 0; y < step; y++) for (let x = 0; x < step; x++) {
        expect(output[y * step + x]).toBe(output[axis === "horizontal" ? x : y * step]);
      }
    });
  }
}

it("matches averaged spatial IDCT samples for every frequency at quarter size", () => {
  // JPEG zigzag order, expressed as (horizontal, vertical) frequencies.
  const frequencies: [number, number][] = [];
  for (let diagonal = 0; diagonal <= 14; diagonal++) {
    const row: [number, number][] = [];
    for (let y = Math.max(0, diagonal - 7); y <= Math.min(7, diagonal); y++) row.push([diagonal - y, y]);
    frequencies.push(...(diagonal % 2 === 0 ? row.reverse() : row));
  }
  for (const [index, [u, v]] of frequencies.entries()) {
    const coefficients = new Int32Array(64), quant = new Uint16Array(64).fill(3);
    coefficients[0] = 24;
    coefficients[index] += 16;
    const output = new Uint8Array(4);
    idctScaledBlock(coefficients, quant, output, index, 2);
    for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) {
      let sum = 0;
      for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 4; dx++) {
        sum += 9 + 12 * (u === 0 ? Math.SQRT1_2 : 1) * (v === 0 ? Math.SQRT1_2 : 1)
          * Math.cos((2 * (x * 4 + dx) + 1) * u * Math.PI / 16)
          * Math.cos((2 * (y * 4 + dy) + 1) * v * Math.PI / 16);
      }
      expect(output[y * 2 + x], `frequency ${u},${v}`).toBe(Math.round(128 + sum / 16));
    }
  }
});
