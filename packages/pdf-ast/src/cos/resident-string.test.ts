import { expect, it, vi } from "vitest";
import { CosByteLexer, CosRangeLexer } from "./lexer.js";

it.each([false, true])("copies plain resident strings without an intermediate numeric array (Buffer: %s)", buffer => {
  const bytes = buffer ? Buffer.from("(plain text) /Tail") : new TextEncoder().encode("(plain text) /Tail");
  const from = vi.spyOn(Uint8Array, "from");
  try {
    const token = new CosByteLexer(bytes).nextToken();
    expect(token).toMatchObject({ kind: "string", bytes: new TextEncoder().encode("plain text"), span: { start: 0, end: 12 } });
    expect(from).not.toHaveBeenCalled();
    bytes.fill(0);
    expect(token).toMatchObject({ bytes: new TextEncoder().encode("plain text") });
  } finally { from.mockRestore(); }
});

it.each([1, 7, 4096, 8192])("preserves string grammar and limits with %i-byte windows", async chunkBytes => {
  for (const text of ["()", "(abc)", "(a\nb)", "(a\rb)", "(a(b)c)", "(a\\123b)", "(unterminated", "(" + "x".repeat(4097) + ")"]) {
    const bytes = new TextEncoder().encode(text + " /Tail");
    const lexer = new CosRangeLexer({ size: bytes.length, chunkBytes,
      async read(at, length) { return bytes.slice(at, at + length); } });
    const expected = new CosByteLexer(bytes);
    for (;;) {
      const token = expected.nextToken();
      expect(await lexer.nextToken()).toEqual(token);
      if (!token) break;
    }
  }
  expect(() => new CosByteLexer(new TextEncoder().encode("(abcd)"), 0, 6, 3).nextToken()).toThrow("maximum byte length");
});
