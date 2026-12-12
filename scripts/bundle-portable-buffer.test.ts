import path from "node:path";
import { readFile } from "node:fs/promises";
import { findPackageJSON } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createContext, runInContext } from "node:vm";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { Volume, createFsFromVolume } from "memfs";
import { findUnreachableBundleOutputs } from "./bundle-graph.mjs";
import { publishBundleOutputs } from "./publish-bundle.mjs";

const bootstrap = fileURLToPath(new URL("../node_modules/@poe-platform/safe-bash/dist/portable-buffer.js", import.meta.url));

it("keeps the published legacy bootstrap importable without installing a Buffer global", async () => {
  const result = await build({ entryPoints: [bootstrap], bundle: true, platform: "browser", format: "iife", write: false, metafile: true });
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports)).toEqual([]);
  const script = result.outputFiles![0]!.text;
  const sandbox = createContext({ TextEncoder, TextDecoder, Uint8Array });
  runInContext(script, sandbox);
  expect(runInContext('typeof Buffer + ":" + typeof process + ":" + typeof setImmediate', sandbox)).toBe("undefined:undefined:undefined");
  const native = createContext({ TextEncoder, TextDecoder, Uint8Array, Buffer });
  runInContext(script, native);
  expect(native.Buffer).toBe(Buffer);
});

it("keeps the published Buffer module local even when a host global exists", async () => {
  const result = await build({
    entryPoints: ["buffer/index.js"],
    bundle: true, platform: "browser", format: "iife", globalName: "adapter", write: false,
  });
  const sandbox = createContext({ TextEncoder, TextDecoder, Uint8Array, Buffer: { host: true } });
  runInContext(result.outputFiles![0]!.text, sandbox);
  expect(runInContext('adapter.Buffer.from("é").toString("hex")', sandbox)).toBe("c3a9");
  expect(runInContext('Buffer.host', sandbox)).toBe(true);
});

it("preserves browser chunks when publishing the installed standalone bootstrap", async () => {
  const root = process.cwd();
  const outdir = path.join(root, "dist");
  const entryPoints = [path.join(root, "publication-a.js"), path.join(root, "publication-b.js")];
  const result = await build({
    absWorkingDir: root, entryPoints, outdir, bundle: true, splitting: true, format: "esm",
    chunkNames: "chunks/[name]-[hash]", write: false, metafile: true,
    plugins: [{
      name: "publication-fixture",
      setup(builder) {
        const shared = path.join(root, "publication-shared.js");
        builder.onResolve({ filter: /.*/ }, args => ({ path: args.path === "publication-shared" ? shared : args.path }));
        builder.onLoad({ filter: /.*/ }, args => ({
          contents: args.path === shared
            ? 'export const marker = "shared publication chunk";'
            : 'export { marker } from "publication-shared";',
          loader: "js",
        }));
      },
    }],
  });
  const volume = new Volume();
  volume.mkdirSync(root, { recursive: true });
  const files = createFsFromVolume(volume).promises;
  await publishBundleOutputs(result, { outdir, entryPoints, workingDirectory: root }, files);
  const standalone = await build({ entryPoints: { "portable-buffer": bootstrap }, outdir, bundle: true,
    platform: "browser", format: "iife", write: false, metafile: true });
  await publishBundleOutputs(standalone, { outdir, entryPoints: [bootstrap], workingDirectory: root }, files);
  const unreachable = new Set(findUnreachableBundleOutputs(result.metafile, entryPoints, root).map(f => path.resolve(root, f)));
  for (const output of result.outputFiles) {
    if (!unreachable.has(path.resolve(root, output.path))) expect(volume.existsSync(output.path), output.path).toBe(true);
  }
  const chunks = result.outputFiles.filter(output => output.path.includes(`${path.sep}chunks${path.sep}`));
  expect(chunks.length).toBeGreaterThan(0);
  for (const chunk of chunks) expect(new Uint8Array(volume.readFileSync(chunk.path) as Buffer)).toEqual(chunk.contents);
  expect(Object.keys(standalone.metafile.inputs).some(input => input.endsWith("browser/buffer.mjs"))).toBe(false);
  const script = volume.readFileSync(path.join(outdir, "portable-buffer.js"), "utf8").toString();
  const realm = createContext({ TextEncoder, TextDecoder, Uint8Array });
  runInContext(script, realm);
  expect(runInContext('typeof Buffer', realm)).toBe("undefined");
  const converter = new URL("./dist/", pathToFileURL(findPackageJSON("@poe-code/document-converter-rust", import.meta.url)!));
  for (const name of ["Liberation", "DejaVu", "NotoSansSC", "JetBrainsMono", "Unicode", "Python"]) {
    expect(await readFile(new URL("LICENSE." + name, converter), "utf8")).not.toBe("");
  }
});
