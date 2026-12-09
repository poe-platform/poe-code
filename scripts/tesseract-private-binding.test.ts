import { expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

it("loads only the local OCR binding on demand without a public package fallback", () => {
  const missingBinding = new Error("Local OCR binding has not been built");
  const load = vi.fn(() => { throw missingBinding; });
  const filename = fileURLToPath(new URL("../packages/tesseract-rust/dist/native-loader.cjs", import.meta.url));
  const exports = {} as { loadNative(): unknown };
  runInNewContext(readFileSync(filename, "utf8"), { exports, __filename: filename,
    require: (specifier: string) => {
      expect(specifier).toBe("node:module");
      return { createRequire: (base: string) => { expect(base).toBe(filename); return load; } };
    }
  });
  expect(load).not.toHaveBeenCalled();
  expect(() => exports.loadNative()).toThrow(missingBinding);
  expect(load.mock.calls).toEqual([[`./poe-tesseract-${process.platform}-${process.arch}.node`]]);
});
