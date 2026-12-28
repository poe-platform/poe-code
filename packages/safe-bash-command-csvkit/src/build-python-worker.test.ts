import { expect, it, vi } from "vitest";
import { Volume, createFsFromVolume } from "memfs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { decompress } from "brotli/decompress";
import { createHash } from "node:crypto";
import { unzipSync, zipSync } from "fflate";

it("generates the Python worker without debug sections, pytimeparse tests or an existing dist directory", async () => {
  const root = new URL("../", import.meta.url);
  const output = fileURLToPath(new URL("dist/python-worker-source.js", root));
  const wasm = createRequire(import.meta.url).resolve("@antonz/python-wasi/dist/python.wasm");
  const header = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
  const debugName = Buffer.from(".debug_info");
  const manifestPath = new URL("vendor/python/manifest.json", root);
  const wheels = [
    zipSync({
      "babel/__init__.py": Buffer.from("version = 'fixture'"),
      "babel/locale-data/en.dat": Buffer.from("English locale data"),
      "babel/locale-data/ja.dat": Buffer.from("Japanese locale data"),
      "babel.dist-info/LICENSE": Buffer.from("License fixture"),
      "babel.dist-info/RECORD": Buffer.from("Unchanged metadata fixture")
    }),
    zipSync({
      "pytimeparse/__init__.py": Buffer.from("version = 'fixture'"),
      "pytimeparse/tests/__init__.py": Buffer.from(""),
      "pytimeparse/tests/testtimeparse.py": Buffer.from("test fixture"),
      "pytimeparse-1.1.8.dist-info/RECORD": Buffer.from([
        "pytimeparse/__init__.py", "pytimeparse/tests/__init__.py", "pytimeparse/tests/testtimeparse.py",
        "pytimeparse-1.1.8.dist-info/RECORD"
      ].map(path => path + ",,").join("\n") + "\n")
    })
  ];
  const entries = wheels.map((wheel, index) => ({
    file: index === 0 ? "babel-fixture.whl" : "pytimeparse-1.1.8-py2.py3-none-any.whl",
    sha256: createHash("sha256").update(wheel).digest("hex")
  }));
  const manifest = JSON.stringify(entries);
  const volume = Volume.fromJSON({
    ...Object.fromEntries(entries.map((entry, index) => [fileURLToPath(new URL("vendor/python/" + entry.file, root)), Buffer.from(wheels[index]!)])),
    [fileURLToPath(manifestPath)]: manifest,
    [wasm]: Buffer.concat([header, Buffer.from([0, debugName.length + 2, debugName.length]), debugName, Buffer.from([0])])
  });
  // Exercise the production settings on small in-memory wheels.
  vi.doMock("node:fs/promises", () => createFsFromVolume(volume).promises);
  vi.doMock("esbuild", () => ({ build: async (options: { define: { PYTHON_WASM: string } }) => {
    expect(Buffer.from(decompress(Buffer.from(JSON.parse(options.define.PYTHON_WASM), "base64")))).toEqual(header);
    expect(options.define).not.toHaveProperty("PYTHON_WHEELS");
    return { outputFiles: [{ text: "worker fixture" }] };
  } }));
  vi.doMock("../scripts/meter-python.mjs", () => ({ meterPythonWasm: (bytes: Uint8Array) => bytes }));
  const compact = vi.fn(async (bytes: Uint8Array, python: Uint8Array) => {
    expect(python.subarray(0, 8)).toEqual(header);
    return bytes;
  });
  vi.doMock("../scripts/compact-babel.mjs", () => ({ compactBabelWheel: compact }));
  try {
    // @ts-expect-error The standalone build script has no public TypeScript API.
    await import("../scripts/build-python-worker.mjs");
    expect(compact).toHaveBeenCalledTimes(1);
    expect(Buffer.from(compact.mock.calls[0]![0])).toEqual(Buffer.from(wheels[0]!));
    expect(volume.readFileSync(output, "utf8")).toBe('export const source = "worker fixture";\n');
    expect(volume.readFileSync(output.replace(".js", ".d.ts"), "utf8")).toBe("export declare const source: string;\n");
    const wheelOutput = fileURLToPath(new URL("dist/python-worker-wheels.js", root));
    const wheelSource = JSON.parse(String(volume.readFileSync(wheelOutput, "utf8")).slice("export const source = ".length, -2)) as string;
    const embedded = JSON.parse(wheelSource.slice("const PYTHON_WHEELS = ".length, -2)) as string[];
    expect(volume.readFileSync(wheelOutput.replace(".js", ".d.ts"), "utf8")).toBe("export declare const source: string;\n");
    expect(embedded).toHaveLength(wheels.length);
    for (const [index, wheel] of wheels.entries()) {
      const original = unzipSync(wheel);
      const retained = unzipSync(decompress(Buffer.from(embedded[index]!, "base64")));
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
    vi.doUnmock("../scripts/compact-babel.mjs");
  }
});

it("avoids per-byte callback allocations when decoding the Python WASI bundle", async () => {
  const { readFileSync } = await import("node:fs");
  const workerSource = readFileSync(new URL("./python-wasi-worker.ts", import.meta.url), "utf8");
  expect(workerSource).not.toContain("Uint8Array.from(atob");
});
