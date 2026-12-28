import { afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { brotliDecompressSync, inflateSync } from "node:zlib";
import { decodeCjkFont, cjkFontLength } from "../dist/index.js";
import { CJK_FONT_BLOCKS } from "../dist/cjk-blocks.js";

const original = readFileSync(new URL("../../pdf-ast-rust/src/fonts/DocumentCjkFallback.ttf", import.meta.url));
afterEach(() => vi.restoreAllMocks());

it("returns the exact canonical font with independent caller-owned bytes", () => {
  const first = decodeCjkFont();
  expect(cjkFontLength).toBe(original.length);
  expect(Buffer.from(first).equals(original)).toBe(true);
  first.fill(0);
  expect(Buffer.from(decodeCjkFont()).equals(original)).toBe(true);
});

it("decodes the same font when host compression is unavailable", () => {
  vi.spyOn(process, "getBuiltinModule").mockReturnValue(undefined);
  expect(Buffer.from(decodeCjkFont()).equals(original)).toBe(true);
});

it("reconstructs the canonical font with bounded decompression scratch", () => {
  const decodedLengths: number[] = [];
  vi.spyOn(process, "getBuiltinModule").mockReturnValue({
    brotliDecompressSync(bytes: Uint8Array) {
      const decoded = brotliDecompressSync(bytes);
      decodedLengths.push(decoded.length);
      return decoded;
    },
    inflateSync(bytes: Uint8Array, options: Parameters<typeof inflateSync>[1]) {
      const decoded = inflateSync(bytes, options);
      decodedLengths.push(decoded.length);
      return decoded;
    }
  });
  expect(Buffer.from(decodeCjkFont()).equals(original)).toBe(true);
  expect(decodedLengths.length).toBeGreaterThan(1);
  expect(Math.max(...decodedLengths)).toBeLessThan(1024 * 1024);
});

it("preserves every independently decoded glyph block and vertical mapping", () => {
  const hash = createHash("sha256");
  for (const [block, [length, encoded, vertical]] of Object.entries(CJK_FONT_BLOCKS)) {
    const bytes = inflateSync(Buffer.from(encoded, "base64"));
    expect(bytes.length).toBe(length);
    hash.update(block + ":");
    hash.update(bytes);
    hash.update(JSON.stringify(vertical));
  }
  expect(hash.digest("hex")).toBe("519fc43492aafd8bbae86923b66adddafaf1d67f18ce12c9587c2b8534425462");
});
