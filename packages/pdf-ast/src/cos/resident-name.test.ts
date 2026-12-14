import { expect, it, vi } from "vitest";
import { CosByteLexer, CosRangeLexer } from "./lexer.js";

it("copies resident name bytes without an intermediate numeric array", () => {
  const bytes = new TextEncoder().encode("/FontName /Helvetica");
  const from = vi.spyOn(Uint8Array, "from");
  try {
    const lexer = new CosByteLexer(bytes);
    expect(lexer.nextToken()).toMatchObject({ kind: "name", decoded: "FontName" });
    expect(lexer.nextToken()).toMatchObject({ kind: "name", decoded: "Helvetica" });
    expect(from).not.toHaveBeenCalled();
  } finally { from.mockRestore(); }
});

it.each(["/", "/FontName", "/A#20B", "/A#GG", "/é", "/#EF#BB#BFName", "/A#00B"])(
  "preserves decoded names, ownership and admissions across every boundary in %s", async spelling => {
    const bytes = new TextEncoder().encode(spelling + " /Tail");
    const expected = new CosByteLexer(bytes).nextToken();
    for (let chunkBytes = 1; chunkBytes <= bytes.length; chunkBytes++) {
      const admitted: number[] = [];
      const lexer = new CosRangeLexer({ size: bytes.length, chunkBytes,
        async read(at, length) { return bytes.slice(at, at + length); }
      }, { onTokenAllocation: amount => admitted.push(amount) });
      const token = await lexer.nextToken();
      expect(token).toEqual(expected);
      expect(admitted.reduce((a, b) => a + b, 0)).toBe((new TextEncoder().encode(spelling).length - 1) * 32);
      expect(await lexer.nextToken()).toMatchObject({ decoded: "Tail" });
      expect(token).toEqual(expected);
      lexer.close();
    }
  }
);

it.each([false, true])("keeps name bytes independent of the source (Buffer=%s)", buffer => {
  const bytes = buffer ? Buffer.from("/FontName ") : new TextEncoder().encode("/FontName ");
  const token = new CosByteLexer(bytes).nextToken();
  bytes.fill(0);
  expect(token).toMatchObject({ decoded: "FontName", rawBytes: new TextEncoder().encode("FontName") });
});

it("enforces the encoded name limit before advancing", () => {
  const limited = new CosByteLexer(new TextEncoder().encode("/FontName "), 0, 10, 4);
  expect(() => limited.nextToken()).toThrow("PDF name token exceeds maximum byte length");
  expect(limited.offset).toBe(4);
});
