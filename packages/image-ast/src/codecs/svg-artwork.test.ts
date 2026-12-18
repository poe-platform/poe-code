import { expect, test } from "vitest";
import { decodeImage } from "./index.js";
import { decodeSvgToStorage, decodeSvgSourceToStorage } from "./svg-storage.js";
import type { ImageByteStorage } from "./png-storage.js";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { fileURLToPath } from "node:url";
import { workerdBundle } from "../../../../scripts/workerd-bundle.fixture.js";

const source = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><defs><linearGradient id="paint"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient></defs><rect width="40" height="30" fill="url(#paint)"/></svg>';

for (const mode of ["buffered", "storage", "source"] as const) {
  for (const prefixed of [false, true]) {
    test(`${mode} renders ${prefixed ? "prefixed" : "default"} SVG namespaces and paint references`, async () => {
      const text = prefixed ? source.replaceAll("<", "<s:").replaceAll("<s:/", "</s:").replace('xmlns=', 'xmlns:s=') : source;
      const bytes = new TextEncoder().encode(text);
      const pages = new Map<number, Uint8Array>();
      const storage: ImageByteStorage = {
        allocate() { return 0; },
        async read(position, length) { return pages.get(position)?.slice(0, length) ?? new Uint8Array(length); },
        async write(position, bytes) { pages.set(position, bytes.slice()); }
      };
      const signal = new AbortController().signal;
      const image = mode === "buffered" ? decodeImage(bytes) : mode === "storage"
        ? await decodeSvgToStorage(bytes, storage, signal)
        : await decodeSvgSourceToStorage({ size: bytes.length, async read(position, length) { return bytes.subarray(position, position + length); } }, storage, signal);
      expect(image).toMatchObject({ width: 40, height: 30, format: "svg" });
      const data = "data" in image ? image.data : pages.get(0)!;
      expect([...data.slice(0, 4)]).toEqual([252, 0, 3, 255]);
      expect([...data.slice(39 * 4, 40 * 4)]).toEqual([3, 0, 252, 255]);
      expect(new TextDecoder().decode(bytes)).toBe(text);
    });
  }
}


test("renders paint references in a Worker without Node or host resources", async () => {
  const bundle = await build({ stdin: {
    resolveDir: fileURLToPath(new URL("../../../../", import.meta.url)), sourcefile: "svg-artwork-worker.ts",
    contents: `import {decodeImage} from './packages/image-ast/src/codecs/index.ts';
      export default {fetch() {const image=decodeImage(new TextEncoder().encode(${JSON.stringify(source)}));
        return Response.json({width:image.width,height:image.height,first:[...image.data.slice(0,4)],last:[...image.data.slice(156,160)],nodeGlobals:typeof process!=='undefined'||typeof Buffer!=='undefined'});}};`
  }, bundle: true, write: false, platform: "browser", conditions: ["workerd"], format: "esm", loader: { ".wasm": "copy" }, outdir: "out/workerd-fixture", logLevel: "silent" });
  const runtime = new Miniflare({ compatibilityDate: "2026-07-01", cf: false, ...workerdBundle(bundle, "export default api.default;") });
  try {
    const response = await runtime.dispatchFetch("https://verify/");
    expect(await response.json()).toEqual({ width: 40, height: 30, first: [252, 0, 3, 255], last: [3, 0, 252, 255], nodeGlobals: false });
  } finally { await runtime.dispose(); }
});

test("preserves cancellation and backing failures for retained artwork", async () => {
  const bytes = new TextEncoder().encode(source), reason = new Error("stop SVG artwork");
  const storage: ImageByteStorage = { allocate() { return 0; }, async read() { throw reason; }, async write() { throw reason; } };
  await expect(decodeSvgToStorage(bytes, storage, AbortSignal.abort(reason))).rejects.toBe(reason);
  await expect(decodeSvgToStorage(bytes, storage, new AbortController().signal)).rejects.toBe(reason);
});

test("unpremultiplies translucent paint before image compositing", async () => {
  const bytes = new TextEncoder().encode(source.replace('stop-color="blue"', 'stop-color="red"').replace('fill="url(#paint)"', 'fill="url(#paint)" opacity="0.5"'));
  const expected = [255, 0, 0, 128];
  expect([...decodeImage(bytes).data.slice(0, 4)]).toEqual(expected);
  const pages = new Map<number, Uint8Array>();
  const storage: ImageByteStorage = {
    allocate() { return 0; },
    async read(position, length) { return pages.get(position)?.slice(0, length) ?? new Uint8Array(length); },
    async write(position, bytes) { pages.set(position, bytes.slice()); }
  };
  await decodeSvgSourceToStorage({ size: bytes.length, async read(position, length) { return bytes.subarray(position, position + length); } }, storage, new AbortController().signal);
  expect([...pages.get(0)!.slice(0, 4)]).toEqual(expected);
});
