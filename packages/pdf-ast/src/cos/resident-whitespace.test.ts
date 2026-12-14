import { expect, it, vi } from "vitest";
import { CosByteLexer, CosRangeLexer } from "./lexer.js";

it("consumes resident token separators without a whitespace iterator per token", () => {
  const bytes = new TextEncoder().encode("1 \t\r\n\f\0 2 3 4 5 ");
  const lexer = new CosByteLexer(bytes);
  const skip = vi.spyOn(lexer, "skipWhitespaceAndCommentsSteps");
  const values = [];
  for (let token = lexer.nextToken(); token; token = lexer.nextToken()) {
    expect(token.kind).toBe("number");
    if (token.kind === "number") values.push(token.value);
  }
  expect(values).toEqual([1, 2, 3, 4, 5]);
  expect(skip).not.toHaveBeenCalled();
});

it.each([1, 2, 3, 7, 16, 4096])("preserves comments and whitespace across %s-byte windows", async chunkBytes => {
  const bytes = new TextEncoder().encode(" \t% leading\r\n1\0%middle\n2\f3% trailing without newline");
  const lexer = new CosRangeLexer({ size: bytes.length, chunkBytes,
    async read(at, length) { return bytes.subarray(at, at + length); } });
  const tokens = [];
  for (let token = await lexer.nextToken(); token; token = await lexer.nextToken()) tokens.push(token);
  expect(tokens).toEqual([
    { kind: "number", value: 1, raw: "1", isInteger: true, span: { start: 13, end: 14 } },
    { kind: "number", value: 2, raw: "2", isInteger: true, span: { start: 23, end: 24 } },
    { kind: "number", value: 3, raw: "3", isInteger: true, span: { start: 25, end: 26 } }
  ]);
});

it("stops resident whitespace at the caller's end offset", () => {
  const bytes = new TextEncoder().encode("1 \t 2");
  const lexer = new CosByteLexer(bytes, 0, 3);
  expect(lexer.nextToken()).toMatchObject({ kind: "number", value: 1 });
  expect(lexer.nextToken()).toBeUndefined();
  expect(lexer.offset).toBe(3);
});
