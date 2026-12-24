import { findPackageJSON } from "node:module";
import { basename, dirname, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { buildBrowserEngine, safeBashBrowserPlugin } from "./build-plugin.mjs";
import { build as esbuild, type BuildOptions } from "esbuild";

const kernelFiles = [
  { name: "safe-bash-kernel.js", text: 'export { Shell } from "./chunk-SHARED123.js"; export const load = () => import("./runtime-LAZY1234.js");' },
  { name: "chunk-SHARED123.js", text: "export class Shell {}" },
  { name: "runtime-LAZY1234.js", text: 'import { Shell } from "./chunk-SHARED123.js"; export default Shell;' }
].map(({ name, text }) => ({ path: resolve("assets", name), text, contents: new TextEncoder().encode(text) }));

vi.mock("esbuild", () => ({
  build: vi.fn(async (options: BuildOptions) => ({
    outputFiles: options.stdin?.contents?.includes("virtual:safe-bash-kernel") ? kernelFiles : [{ text: "" }],
    metafile: { inputs: { [resolve(dirname(findPackageJSON("@poe-platform/safe-bash", import.meta.url)!), "dist/node_modules/safe-bash-command-jq-wasm/dist/index.js")]: {} } }
  }))
}));

vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    readFile: vi.fn((path: Parameters<typeof fs.readFile>[0], options?: Parameters<typeof fs.readFile>[1]) => {
      if (typeof path === "string" && ["/packages/safe-bash/package.json", "/packages/safe-fs/package.json"].some(name => path.endsWith(name)))
        throw new Error("Sibling workspace metadata is unavailable");
      return fs.readFile(path, options);
    })
  };
});

it("prepares installed engine workers without sibling workspace metadata", async () => {
  const engine = await buildBrowserEngine({ workersOnly: true });
  expect(engine.bash).toBe(resolve(dirname(findPackageJSON("@poe-platform/safe-bash", import.meta.url)!), "dist"));
  expect(engine.filesystem).toBe(resolve(dirname(findPackageJSON("@poe-platform/safe-fs", resolve(engine.bash, "index.js"))!), "dist/core.js"));
  expect(Object.keys(engine.workerSources)).toEqual(["regex", "ere"]);
});

vi.mock("vite", () => ({
  build: async (config: {
    plugins: ReturnType<typeof safeBashBrowserPlugin>[];
    worker: { plugins(): ReturnType<typeof safeBashBrowserPlugin>[] };
  }) => {
    const plugins = [...config.plugins, ...config.worker.plugins()];
    for (const plugin of plugins) plugin.configResolved({ command: "build" });
    await Promise.all(plugins.map(async plugin => {
      const assets: { type: string; fileName: string; source: string | Uint8Array }[] = [];
      await plugin.generateBundle.call({ emitFile: (asset: typeof assets[number]) => assets.push(asset) });
      expect(assets.filter(asset => asset.fileName.startsWith("assets/") && !asset.fileName.startsWith("assets/runtime/"))).toEqual(kernelFiles.map(file => ({
        type: "asset",
        fileName: `assets/${basename(file.path)}`,
        source: file.contents
      })));
      expect(assets.some(asset => asset.fileName === "assets/runtime/jq.wasm" && asset.source instanceof Uint8Array && WebAssembly.validate(asset.source))).toBe(true);
      expect(assets.some(asset => asset.fileName === "assets/runtime/jq.cjs")).toBe(true);
      expect(assets.some(asset => asset.fileName === "assets/runtime/safe-bash-command-jq-wasm-THIRD_PARTY_LICENSES.txt")).toBe(true);
      expect(assets.filter(asset => asset.fileName.endsWith(".LICENSE.txt"))).toHaveLength(3);
    }));
  }
}));

it("emits every production kernel chunk with intact imports from one shared compilation", async () => {
  vi.mocked(esbuild).mockClear();
  await import("../../scripts/build.mjs");
  const kernels = vi.mocked(esbuild).mock.calls.filter(([options]) => options.stdin?.contents.includes("virtual:safe-bash-kernel"));
  expect(kernels).toHaveLength(1);
  expect(kernels[0]![0]).toMatchObject({ splitting: true, outdir: "assets", entryNames: "safe-bash-kernel", write: false, format: "esm" });
  const workers = vi.mocked(esbuild).mock.calls.filter(([options]) => options.format === "iife");
  expect(workers).toHaveLength(2);
  for (const [options] of workers) expect(options.splitting).toBeUndefined();
});
