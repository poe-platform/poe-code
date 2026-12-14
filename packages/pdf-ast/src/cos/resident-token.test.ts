import { expect, it } from "vitest";
import { CosByteLexer, CosRangeLexer } from "./lexer.js";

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
