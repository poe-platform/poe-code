import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { expect, it } from "vitest";
import { workerdBundle } from "./workerd-bundle.fixture.js";

it("XZ page-backed growth round trips simultaneous instances in workerd", async () => {
  const bundle = await build({
    stdin: { contents: 'export { createCodec, loadRawCodecFactory } from "./packages/safe-bash-compression-engine/src/codec-loader.ts";', resolveDir: process.cwd() },
    bundle: true, platform: "browser", conditions: ["workerd"], format: "esm", write: false,
    loader: { ".wasm": "copy" }, outdir: "out/workerd-fixture",
  });
  const runtime = new Miniflare({ compatibilityDate: "2026-07-01", cf: false, ...workerdBundle(bundle, `
    export default { async fetch(request) {
      const plain = new Uint8Array(await request.arrayBuffer());
      const factory = await api.loadRawCodecFactory("xz"), modules = [];
      const wrap = wasi => {
        const module = factory(wasi);
        if (!(module.memory instanceof WebAssembly.Memory)) throw new Error("missing linear memory");
        modules.push(module);
        return module;
      };
      const options = { format: "xz", level: 6, decompress: false };
      const signal = new AbortController().signal;
      const encoder = await api.createCodec(options, signal, wrap);
      const decoder = await api.createCodec({ ...options, decompress: true }, signal, wrap);
      const run = (codec, bytes) => {
        const chunks = []; let offset = 0;
        for (let step = 0; step < 1000; step++) {
          const output = new Uint8Array(65536);
          const result = codec.step(bytes.subarray(offset, offset + 65536), output, offset + 65536 >= bytes.length);
          offset += result.consumed; chunks.push(output.subarray(0, result.produced));
          if (result.status === "end") return new Blob(chunks);
        }
        throw new Error("no progress");
      };
      try {
        if (modules[0].memory === modules[1].memory) throw new Error("shared memory");
        const compressed = new Uint8Array(await run(encoder, plain).arrayBuffer());
        return new Response(run(decoder, compressed));
      } finally {
        encoder.close(); decoder.close();
        if (modules.some(module => module.bridge_used() !== 0)) throw new Error("retained allocations");
      }
    }};`) });
  try {
    const plain = Uint8Array.from({ length: 131073 }, (_, index) => index % 251);
    const response = await runtime.dispatchFetch("https://xz.test", { method: "POST", body: plain });
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(plain);
  } finally { await runtime.dispose(); }
});
