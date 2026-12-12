import path from "node:path";
import { build } from "esbuild";
import { Volume } from "memfs";
import { expect, it } from "vitest";
import { resolvePrivateCommandBuild } from "./bundle-safe-bash.mjs";

it("keeps copied private command assets inside a package dist directory", async () => {
  const name = "safe-bash-command-fixture";
  const volume = Volume.fromJSON({
    [`/repo/packages/${name}/src/index.ts`]: 'import module from "./runtime.wasm"; export { module };',
    [`/repo/packages/${name}/src/runtime.wasm`]: "wasm fixture"
  });
  const profile = { version: "1.0.0", dependencies: {}, devDependencies: {}, portable: true };
  const recipe = resolvePrivateCommandBuild("/repo", { [name]: profile }, [{ dir: name, pkg: {
    ...profile, name, private: true, type: "module", exports: { ".": { import: "./dist/index.js", types: "./dist/index.d.ts" } }
  } }], { alias: {}, external: [], portable: true });
  const result = await build({ ...recipe, inject: [], plugins: [{ name: "memory", setup(builder) {
    builder.onResolve({ filter: /.*/ }, args => ({ path: path.resolve(args.resolveDir || "/repo", args.path), namespace: "memory" }));
    builder.onLoad({ filter: /.*/, namespace: "memory" }, args => ({
      contents: new Uint8Array(volume.readFileSync(args.path) as Buffer),
      resolveDir: path.dirname(args.path), loader: args.path.endsWith(".wasm") ? "copy" : "js"
    }));
  } }] });
  const assets = result.outputFiles!.filter(output => output.path.endsWith(".wasm"));
  expect(assets).toHaveLength(1);
  for (const asset of assets) {
    const parts = path.relative("/repo", asset.path).split(path.sep);
    expect(parts[0]).toBe("packages");
    expect(parts[2]).toBe("dist");
    expect(asset.text).toBe("wasm fixture");
  }
});

it.each([false, true])("keeps copied private command assets inside built package directories (portable=%s)", async portable => {
  const name = "safe-bash-command-asset-fixture";
  const profile = { version: "0.0.1", dependencies: {}, devDependencies: {}, portable };
  const recipe = resolvePrivateCommandBuild("/repo", { [name]: profile }, [{ dir: name, pkg: {
    name, ...profile, private: true, type: "module",
    exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } },
  } }], { alias: {}, external: [], portable });
  const result = await build({ ...recipe, inject: [], metafile: true, plugins: [{
    name: "in-memory-private-assets",
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, args => ({
        path: args.path.endsWith(".wasm") ? "/repo/engine.wasm" : "/repo/entry.js", namespace: "fixture",
      }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, args => args.path.endsWith(".wasm")
        ? { contents: Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0), loader: "copy" }
        : { contents: 'import engine from "./engine.wasm"; export { engine };', loader: "js" });
    },
  }] });
  const outputs = new Set(result.outputFiles!.map(output => output.path));
  expect([...outputs].some(filename => filename.endsWith(".wasm"))).toBe(true);
  for (const filename of outputs) {
    const parts = path.relative("/repo", filename).split(path.sep);
    expect(parts[0]).toBe("packages");
    expect(parts[2]).toBe("dist");
  }
  for (const output of Object.values(result.metafile!.outputs)) {
    for (const edge of output.imports.filter(edge => !edge.external)) {
      expect(outputs.has(path.resolve("/repo", edge.path))).toBe(true);
    }
  }
});
