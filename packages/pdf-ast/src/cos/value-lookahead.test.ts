import { expect, it, vi } from "vitest";
import { CosRangeLexer } from "./lexer.js";
import { parseCosRangeValue } from "./range-parser.js";

it("tokenizes each numeric array operand once while recognizing indirect references", async () => {
  const bytes = new TextEncoder().encode("[0 1 2 3 4 5 6 7 8 9 10 0 R 11 12]");
  const source = { size: bytes.length, chunkBytes: 4, async read(at: number, length: number) {
    return bytes.slice(at, at + length);
  } };
  const next = CosRangeLexer.prototype.nextToken;
  const numbers: number[] = [];
  const spy = vi.spyOn(CosRangeLexer.prototype, "nextToken").mockImplementation(async function (this: CosRangeLexer) {
    const token = await next.call(this);
    if (token?.kind === "number") numbers.push(token.span.start);
    return token;
  });
  let result: Awaited<ReturnType<typeof parseCosRangeValue>>;
  try { result = await parseCosRangeValue(source, 0); }
  finally { spy.mockRestore(); }
  expect(result.offset).toBe(bytes.length);
  expect(result.value).toMatchObject({ kind: "array", items: [
    ...Array.from({ length: 10 }, (_, value) => ({ kind: "number", value })),
    { kind: "ref", objectNumber: 10, generationNumber: 0 },
    { kind: "number", value: 11 }, { kind: "number", value: 12 }
  ] });
  expect(numbers).toHaveLength(new Set(numbers).size);
});

it.each([
  ["1 2 3 R", 1, { kind: "number", value: 1 }],
  ["1 2 R 3", 5, { kind: "ref", objectNumber: 1, generationNumber: 2 }],
  ["[1 2 [3 4] 5 6] 7", 15, { kind: "array", items: [
    { kind: "number", value: 1 }, { kind: "number", value: 2 },
    { kind: "array", items: [{ kind: "number", value: 3 }, { kind: "number", value: 4 }] },
    { kind: "number", value: 5 }, { kind: "number", value: 6 }
  ] }],
  ["[1.5 2 3 R -0 1.0]", 18, { kind: "array", items: [
    { kind: "number", value: 1.5 }, { kind: "ref", objectNumber: 2, generationNumber: 3 },
    { kind: "number", value: -0 }, { kind: "number", value: 1, isInteger: false }
  ] }]
])("preserves lookahead grammar and the final offset for %s", async (text, offset, value) => {
  const bytes = new TextEncoder().encode(text);
  const source = { size: bytes.length, chunkBytes: 3, async read(at: number, length: number) {
    return bytes.slice(at, at + length);
  } };
  expect(await parseCosRangeValue(source, 0)).toMatchObject({ value, offset });
});

it("decodes strings after numeric lookahead using their selected backing", async () => {
  const bytes = new TextEncoder().encode("<< /A [1 2 (inline)] /B (stored) /C [3 4 <4142>] >>");
  const source = { size: bytes.length, chunkBytes: 4, async read(at: number, length: number) {
    return bytes.slice(at, at + length);
  } };
  const data = new Uint8Array(64); let end = 0;
  const storage = {
    allocate(length: number) { const at = end; end += length; return at; },
    async write(at: number, bytes: Uint8Array) { data.set(bytes, at); },
    async read(at: number, length: number) { return data.subarray(at, at + length); }
  };
  const result = await parseCosRangeValue(source, 0, { stringStorage: storage, storedStringKeys: ["B"] });
  expect(result.value).toMatchObject({ kind: "dict", entries: [
    { key: { decoded: "A" }, value: { kind: "array", items: [
      { kind: "number", value: 1 }, { kind: "number", value: 2 },
      { kind: "string", bytes: new TextEncoder().encode("inline") }
    ] } },
    { key: { decoded: "B" }, value: { kind: "string", bytes: new Uint8Array(),
      storedBytes: { storage, position: 0, byteLength: 6 } } },
    { key: { decoded: "C" }, value: { kind: "array", items: [
      { kind: "number", value: 3 }, { kind: "number", value: 4 },
      { kind: "string", bytes: new TextEncoder().encode("AB") }
    ] } }
  ] });
  expect(end).toBe(6);
  expect(data.subarray(0, end)).toEqual(new TextEncoder().encode("stored"));
});
