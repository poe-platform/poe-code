import { expect, it, vi } from "vitest";
import { CosByteLexer, CosRangeLexer } from "./lexer.js";

it("reads short resident numbers without entering a number generator", () => {
  const text = "12 -1.25 +0.5 .75 -0 1. ";
  const lexer = new CosByteLexer(new TextEncoder().encode(text.repeat(100)));
  const prototype = Object.getPrototypeOf(Object.getPrototypeOf((function* () {})())) as Generator;
  const next = prototype.next;
  let calls = 0;
  const numbers: number[] = [];
  prototype.next = function (...args) { calls++; return next.apply(this, args); };
  try {
    for (;;) {
      const token = lexer.nextToken();
      if (!token) break;
      if (token.kind === "number") numbers.push(token.value);
    }
  } finally { prototype.next = next; }
  expect(numbers).toEqual(Array.from({ length: 100 }, () => [12, -1.25, 0.5, 0.75, -0, 1]).flat());
  expect(calls).toBeLessThan(1500);
});

it("preserves spellings across the resident limit and input boundaries", async () => {
  for (const length of [63, 64, 65]) for (const chunkBytes of [1, 64, 128]) for (const compactNumbers of [false, true]) {
    const raw = "0".repeat(length - 4) + "1.25", bytes = new TextEncoder().encode(raw + " ET");
    const source = { size: bytes.length, chunkBytes, async read(at: number, count: number) { return bytes.subarray(at, at + count); } };
    const lexer = new CosRangeLexer(source, { compactNumbers });
    expect(await lexer.nextToken()).toEqual({ kind: "number", value: 1.25, raw, isInteger: false, span: { start: 0, end: length } });
    expect(await lexer.nextToken()).toMatchObject({ kind: "keyword", value: "ET" });
  }
});

it.each([false, true])("preserves numeric admission and token limits (compact=%s)", async compactNumbers => {
  const bytes = new TextEncoder().encode("123.45 ");
  const source = { size: bytes.length, chunkBytes: 64, async read(at: number, count: number) { return bytes.subarray(at, at + count); } };
  const admitted: number[] = [];
  const lexer = new CosRangeLexer(source, { compactNumbers, maxTokenBytes: 2, onTokenAllocation(size) { admitted.push(size); } });
  await expect(lexer.nextToken()).rejects.toMatchObject({ code: "E_LIMIT" });
  expect(lexer.offset).toBe(3);
  expect(admitted).toEqual(compactNumbers ? [16384] : [32, 32, 32]);
  const failure = new Error("admission rejected");
  const rejected = new CosRangeLexer(source, { compactNumbers, onTokenAllocation() { throw failure; } });
  await expect(rejected.nextToken()).rejects.toBe(failure);
  expect(rejected.offset).toBe(0);
});

it("reads ASCII numeric spellings without allocating UTF-8 decoder views", () => {
  const raw = ["12", "-1.25", "+0.5", ".75", "-0", "1."];
  const lexer = new CosByteLexer(new TextEncoder().encode(raw.join(" ")));
  const decode = vi.spyOn(TextDecoder.prototype, "decode");
  try {
    for (const spelling of raw) expect(lexer.nextToken()).toMatchObject({ kind: "number", raw: spelling });
    expect(decode).not.toHaveBeenCalled();
  } finally { decode.mockRestore(); }
});

it.each([false, true])("matches ranged numeric parsing for signs, fractions and recovery (compact=%s)", async compactNumbers => {
  for (const sign of ["", "+", "-"]) for (const spelling of ["0", "007", ".125", "1.", "0001.25", "12345678901234567890", "1e-3", "1E+2", "1-2", "."]) {
    const bytes = new TextEncoder().encode(sign + spelling + " ET");
    const resident = new CosRangeLexer({ size: bytes.length, chunkBytes: bytes.length,
      async read(at, length) { return bytes.subarray(at, at + length); } }, { compactNumbers });
    const ranged = new CosRangeLexer({ size: bytes.length, chunkBytes: 1,
      async read(at, length) { return bytes.subarray(at, at + length); } }, { compactNumbers });
    for (;;) {
      const token = await resident.nextToken();
      expect(await ranged.nextToken()).toEqual(token);
      if (!token) break;
    }
  }
});
