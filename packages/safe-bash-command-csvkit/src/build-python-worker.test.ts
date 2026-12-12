import { expect, it, vi } from "vitest";
import { Volume, createFsFromVolume } from "memfs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

it("generates the Python worker without debug sections or an existing dist directory", async () => {
  const root = new URL("../", import.meta.url);
  const output = fileURLToPath(new URL("dist/python-worker-source.js", root));
  const wasm = createRequire(import.meta.url).resolve("@antonz/python-wasi/dist/python.wasm");
  const header = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
  const debugName = Buffer.from(".debug_info");
  const volume = Volume.fromJSON({
    [fileURLToPath(new URL("vendor/python/manifest.json", root))]: "[]",
    [wasm]: Buffer.concat([header, Buffer.from([0, debugName.length + 2, debugName.length]), debugName, Buffer.from([0])])
  });
  vi.doMock("node:fs/promises", () => createFsFromVolume(volume).promises);
  vi.doMock("esbuild", () => ({ build: async (options: { define: { PYTHON_WASM: string } }) => {
    expect(gunzipSync(Buffer.from(JSON.parse(options.define.PYTHON_WASM), "base64"))).toEqual(header);
    return { outputFiles: [{ text: "worker fixture" }] };
  } }));
  vi.doMock("../scripts/meter-python.mjs", () => ({ meterPythonWasm: (bytes: Uint8Array) => bytes }));
  try {
    // @ts-expect-error The standalone build script has no public TypeScript API.
    await import("../scripts/build-python-worker.mjs");
    expect(volume.readFileSync(output, "utf8")).toBe('export const source = "worker fixture";\n');
    expect(volume.readFileSync(output.replace(".js", ".d.ts"), "utf8")).toBe("export declare const source: string;\n");
  } finally {
    vi.doUnmock("node:fs/promises");
    vi.doUnmock("esbuild");
    vi.doUnmock("../scripts/meter-python.mjs");
  }
});

it("avoids per-byte callback allocations when decoding the Python WASI bundle", async () => {
  const { readFileSync } = await import("node:fs");
  const workerSource = readFileSync(new URL("./python-wasi-worker.ts", import.meta.url), "utf8");
  expect(workerSource).not.toContain("Uint8Array.from(atob");
});
