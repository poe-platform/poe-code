import { expect, it } from "vitest";
import { CosByteLexer, CosRangeLexer } from "./lexer.js";

it("does not copy a full source chunk to read one small indexed value", async () => {
  const bytes = new Uint8Array(65536).fill(32);
  bytes.set(new TextEncoder().encode("/FontName /Helvetica"));
  let copied = 0;
  const lexer = new CosRangeLexer({ size: bytes.length, chunkBytes: 65536,
    async read(at, length) { copied += length; return bytes.slice(at, at + length); }
  });
  expect(await lexer.nextToken()).toEqual(new CosByteLexer(bytes).nextToken());
  expect(copied).toBeLessThanOrEqual(4096);
});

it("uses full source chunks after the initial window for long tokens", async () => {
  const bytes = new TextEncoder().encode("(" + "a".repeat(9000) + ") /Tail" + " ".repeat(65536));
  const reads: number[] = [];
  const lexer = new CosRangeLexer({ size: bytes.length, chunkBytes: 65536,
    async read(at, length) { reads.push(length); return bytes.slice(at, at + length); }
  });
  const buffered = new CosByteLexer(bytes);
  expect(await lexer.nextToken()).toEqual(buffered.nextToken());
  expect(await lexer.nextToken()).toEqual(buffered.nextToken());
  expect(reads).toHaveLength(2);
  expect(reads[0]).toBeLessThanOrEqual(4096);
  expect(reads[1]).toBeGreaterThan(60000);
});

it("keeps lookahead and rewinds exact across the initial window", async () => {
  const bytes = new TextEncoder().encode(" ".repeat(4094) + "12 0 R /Tail");
  const lexer = new CosRangeLexer({ size: bytes.length, chunkBytes: 65536,
    async read(at, length) { return bytes.slice(at, at + length); }
  });
  const buffered = new CosByteLexer(bytes);
  expect(await lexer.nextToken()).toEqual(buffered.nextToken());
  const at = lexer.offset;
  expect(await lexer.nextToken()).toEqual(buffered.nextToken());
  lexer.offset = at; buffered.offset = at;
  while (true) {
    const token = buffered.nextToken();
    expect(await lexer.nextToken()).toEqual(token);
    if (!token) break;
  }
});

it.each([1, 2])("preserves cancellation from read %i before using its bytes", async abortRead => {
  const bytes = new TextEncoder().encode(" ".repeat(4096) + "/Tail");
  const controller = new AbortController(), reason = new Error("cancel lexer read");
  let reads = 0;
  const lexer = new CosRangeLexer({ size: bytes.length, chunkBytes: 65536,
    async read(at, length) {
      if (++reads === abortRead) controller.abort(reason);
      return bytes.slice(at, at + length);
    }
  }, { signal: controller.signal });
  await expect(lexer.nextToken()).rejects.toBe(reason);
  expect(reads).toBe(abortRead);
});
