import { findPackageJSON } from "node:module";
import { dirname, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { buildBrowserEngine } from "./build-plugin.mjs";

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
