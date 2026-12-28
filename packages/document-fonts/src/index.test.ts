import { afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { decodeCjkFont, cjkFontLength } from "../dist/index.js";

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
