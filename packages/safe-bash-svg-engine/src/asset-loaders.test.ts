import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { describe, expect, it, vi } from "vitest";

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

for (const native of [true, false]) {
  describe(native ? "native asset decoding" : "fallback asset decoding", () => {
    function context() {
      const bytes = class extends Uint8Array {};
      const decode = vi.fn((text: string) => new bytes(Buffer.from(text, "base64")));
      Object.defineProperty(bytes, "fromBase64", { value: native ? decode : undefined });
      Object.defineProperty(bytes, "from", { value: () => { throw new Error("Asset decoding must not use an iterable"); } });
      return { Uint8Array: bytes, atob: vi.fn(atob), decode, module: { exports: {} } };
    }

    it("preserves font bytes without iterable allocation", async () => {
      const globals = context();
      const source = await readFile(new URL("../dist/font.js", import.meta.url), "utf8");
      runInNewContext(transformSync(source, { format: "cjs" }).code, globals);
      const { font, fonts } = globals.module.exports as { font: Uint8Array; fonts: Uint8Array[] };
      expect(fonts).toHaveLength(3);
      expect(hash(fonts[1]!)).toBe(hash(await readFile(new URL("../assets/DejaVuSans.ttf", import.meta.url))));
      expect(hash(fonts[2]!)).toBe(hash(await readFile(new URL("../assets/DejaVuSans-Bold.ttf", import.meta.url))));
      expect(hash(font)).toBe(hash(await readFile(new URL("../assets/LiberationSans-Regular.ttf", import.meta.url))));
      expect(globals.decode).toHaveBeenCalledTimes(native ? 3 : 0);
      expect(globals.atob).toHaveBeenCalledTimes(native ? 0 : 3);
    });

    it("decodes Wasm lazily and shares pending and completed compilation", async () => {
      const globals = context();
      const compiled = {};
      let finish: ((module: object) => void) | undefined;
      const compile = vi.fn((_bytes: Uint8Array) => new Promise<object>(resolve => { finish = resolve; }));
      const source = await readFile(new URL("../dist/module.js", import.meta.url), "utf8");
      runInNewContext(transformSync(source, { format: "cjs" }).code, { ...globals, WebAssembly: { compile } });
      const { loadWasm } = globals.module.exports as { loadWasm(): Promise<object> };
      expect(compile).not.toHaveBeenCalled();
      expect(globals.decode).not.toHaveBeenCalled();
      expect(globals.atob).not.toHaveBeenCalled();
      const first = loadWasm();
      const second = loadWasm();
      const pending = Promise.all([first, second]);
      finish?.(compiled);
      const loaded = await pending;
      expect(loaded[0]).toBe(compiled);
      expect(loaded[1]).toBe(compiled);
      expect(await loadWasm()).toBe(compiled);
      expect(compile).toHaveBeenCalledTimes(1);
      expect(hash(compile.mock.calls[0]![0])).toBe(hash(await readFile(new URL("../dist/renderer.wasm", import.meta.url))));
      expect(globals.decode).toHaveBeenCalledTimes(native ? 1 : 0);
      expect(globals.atob).toHaveBeenCalledTimes(native ? 0 : 1);
    });
  });
}
