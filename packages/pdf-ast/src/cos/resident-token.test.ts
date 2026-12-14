import { expect, it, vi } from "vitest";
import { CosByteLexer, CosRangeLexer } from "./lexer.js";

it("dispatches resident operands without generator frames", async () => {
  const bytes = new TextEncoder().encode("0 [ 12 -1.25 +.5 -0 1. /Name (plain text) ]");
  const lexer = new CosRangeLexer({ size: bytes.length, chunkBytes: 4096,
    async read(at, length) { return bytes.subarray(at, at + length); } });
  await lexer.nextToken();
  const prototype = Object.getPrototypeOf(Object.getPrototypeOf((function* () {})())) as Generator;
  const next = vi.spyOn(prototype, "next");
  const tokens = [];
  let calls: number;
  try {
    for (;;) {
      const token = lexer.nextToken();
      if (token instanceof Promise) throw new Error("Resident token unexpectedly suspended");
      if (!token) break;
      tokens.push(token);
    }
    calls = next.mock.calls.length;
  } finally { next.mockRestore(); lexer.close(); }
  expect(tokens.map(token => token.kind)).toEqual(["array-start", ...Array(5).fill("number"), "name", "string", "array-end"]);
  expect(calls).toBe(0);
});

it("checks cancellation before consuming a resident operand", async () => {
  const bytes = new TextEncoder().encode("0 123"), controller = new AbortController();
  const lexer = new CosRangeLexer({ size: bytes.length, chunkBytes: 4096,
    async read(at, length) { return bytes.subarray(at, at + length); } }, { signal: controller.signal });
  await lexer.nextToken();
  const offset = lexer.offset, reason = new Error("stop before resident token");
  controller.abort(reason);
  await expect(lexer.nextToken()).rejects.toBe(reason);
  expect(lexer.offset).toBe(offset);
  lexer.close();
});

it("returns resident tokens without allocating a promise", async () => {
  const bytes = new TextEncoder().encode("0 12 /Name true null [ ] << >> (hello) <4142> q");
  const lexer = new CosRangeLexer({ size: bytes.length, chunkBytes: 4096,
    async read(at, length) { return bytes.subarray(at, at + length); } });
  const buffered = new CosByteLexer(bytes);
  expect(await lexer.nextToken()).toEqual(buffered.nextToken());
  for (;;) {
    const expected = buffered.nextToken(), token = lexer.nextToken();
    expect(token).not.toBeInstanceOf(Promise);
    expect(token).toEqual(expected);
    if (!expected) break;
  }
});

it("releases the cursor after a resident token fails admission", async () => {
  const bytes = new TextEncoder().encode("0 12 34"), reason = new Error("admission");
  let reject = false;
  const lexer = new CosRangeLexer({ size: bytes.length, chunkBytes: 4096,
    async read(at, length) { return bytes.subarray(at, at + length); },
    retainMemory() { if (reject) throw reason; } });
  await lexer.nextToken();
  reject = true;
  await expect(lexer.nextToken()).rejects.toBe(reason);
  reject = false;
  expect(await lexer.nextToken()).toMatchObject({ kind: "number", value: 12 });
});
