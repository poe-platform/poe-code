import { expect, it, vi } from "vitest";
import { Volume, createFsFromVolume } from "memfs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { unzipSync } from "fflate";

it("generates the Python worker without debug sections, pytimeparse tests or an existing dist directory", async () => {
  const root = new URL("../", import.meta.url);
  const output = fileURLToPath(new URL("dist/python-worker-source.js", root));
  const wasm = createRequire(import.meta.url).resolve("@antonz/python-wasi/dist/python.wasm");
  const header = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
  const debugName = Buffer.from(".debug_info");
  const manifestPath = new URL("vendor/python/manifest.json", root);
  const manifest = readFileSync(manifestPath, "utf8");
  const entries = JSON.parse(manifest) as { file: string }[];
  const wheels = entries.map(entry => readFileSync(new URL("vendor/python/" + entry.file, root)));
  const volume = Volume.fromJSON({
    ...Object.fromEntries(entries.map((entry, index) => [fileURLToPath(new URL("vendor/python/" + entry.file, root)), wheels[index]!])),
    [fileURLToPath(manifestPath)]: manifest,
    [wasm]: Buffer.concat([header, Buffer.from([0, debugName.length + 2, debugName.length]), debugName, Buffer.from([0])])
  });
  vi.doMock("node:fs/promises", () => createFsFromVolume(volume).promises);
  vi.doMock("esbuild", () => ({ build: async (options: { define: { PYTHON_WASM: string } }) => {
    expect(gunzipSync(Buffer.from(JSON.parse(options.define.PYTHON_WASM), "base64"))).toEqual(header);
    expect(options.define).not.toHaveProperty("PYTHON_WHEELS");
    return { outputFiles: [{ text: "worker fixture" }] };
  } }));
  vi.doMock("../scripts/meter-python.mjs", () => ({ meterPythonWasm: (bytes: Uint8Array) => bytes }));
  try {
    // @ts-expect-error The standalone build script has no public TypeScript API.
    await import("../scripts/build-python-worker.mjs");
    expect(volume.readFileSync(output, "utf8")).toBe('export const source = "worker fixture";\n');
    expect(volume.readFileSync(output.replace(".js", ".d.ts"), "utf8")).toBe("export declare const source: string;\n");
    const wheelOutput = fileURLToPath(new URL("dist/python-worker-wheels.js", root));
    const wheelSource = JSON.parse(String(volume.readFileSync(wheelOutput, "utf8")).slice("export const source = ".length, -2)) as string;
    const embedded = JSON.parse(wheelSource.slice("const PYTHON_WHEELS = ".length, -2)) as string[];
    expect(volume.readFileSync(wheelOutput.replace(".js", ".d.ts"), "utf8")).toBe("export declare const source: string;\n");
    expect(embedded).toHaveLength(wheels.length);
    for (const [index, wheel] of wheels.entries()) {
      const original = unzipSync(wheel);
      const retained = unzipSync(Buffer.from(embedded[index]!, "base64"));
      const removed = ["pytimeparse/tests/testtimeparse.py", "pytimeparse/tests/__init__.py"];
      expect(Object.keys(retained)).toEqual(Object.keys(original).filter(path => !removed.includes(path)));
      for (const [path, bytes] of Object.entries(retained)) {
        if (path === "pytimeparse-1.1.8.dist-info/RECORD") {
          const rows = Buffer.from(bytes).toString().trimEnd().split("\n");
          expect(rows.map(row => row.split(",")[0]).sort()).toEqual(Object.keys(retained).sort());
          expect(Buffer.from(bytes).toString()).toBe(Buffer.from(original[path]!).toString()
            .split("\n").filter(row => !removed.some(name => row.startsWith(name + ","))).join("\n"));
        } else {
          // Preserve every runtime module, data file, locale, license and other wheel's metadata.
          expect(Buffer.from(bytes).equals(original[path]!)).toBe(true);
        }
      }
      expect(Buffer.from(volume.readFileSync(fileURLToPath(new URL("vendor/python/" + entries[index]!.file, root)))).equals(wheel)).toBe(true);
    }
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
