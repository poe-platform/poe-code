import { findPackageJSON } from "node:module";
import { dirname, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { buildBrowserEngine, safeBashBrowserPlugin } from "./build-plugin.mjs";
import { build as esbuild } from "esbuild";

vi.mock("esbuild", () => ({
  build: vi.fn(async () => ({ outputFiles: [{ text: "" }], metafile: { inputs: {} } }))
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
      const assets: { fileName: string; source: string }[] = [];
      await plugin.generateBundle.call({ emitFile: (asset: { fileName: string; source: string }) => assets.push(asset) });
      expect(assets.some(asset => asset.fileName === "assets/safe-bash-kernel.js")).toBe(true);
    }));
  }
}));

it("compiles the production kernel once for the page and execution worker", async () => {
  vi.mocked(esbuild).mockClear();
  await import("../../scripts/build.mjs");
  const kernels = vi.mocked(esbuild).mock.calls.filter(([options]) => options.stdin?.contents.includes("virtual:safe-bash-kernel"));
  expect(kernels).toHaveLength(1);
});
