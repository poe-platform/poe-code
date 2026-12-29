import { readFile } from "node:fs/promises";
import binaryen from "binaryen";
import { expect, test } from "vitest";

test("the generated renderer uses the wasm32 address space without a fuel quota", async () => {
  const bytes = await readFile(new URL("../dist/renderer.wasm", import.meta.url));
  const module = binaryen.readBinary(bytes);
  try { expect(module.getMemoryInfo().max).toBe(65_536); }
  finally { module.dispose(); }
  expect(WebAssembly.Module.exports(new WebAssembly.Module(bytes)).map(item => item.name)).not.toContain("svgFuel");
});
