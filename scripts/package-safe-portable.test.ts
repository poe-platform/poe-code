import { expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createFsFromVolume, Volume } from "memfs";
import { type BuildOptions } from "esbuild";
import { packageSafeLibraries } from "./package-safe.mjs";

vi.mock(
  "../packages/package-lint/dist/bundle-policy.js",
  () => import("../packages/package-lint/src/bundle-policy.js")
);
vi.mock(
  "../packages/package-lint/dist/source-files.js",
  () => import("../packages/package-lint/src/source-files.js")
);

function optionalLeftovers() {
  const data: Record<string, string> = {
    "/repo/package.json": JSON.stringify({ license: "MIT", exports: {
      "./safe-js": { types: "./packages/safe-js/dist/index.d.ts", import: "./packages/safe-js/dist/index.js" },
    } }),
  };
  for (const name of ["safe-fs", "safe-js", "safe-bash"]) {
    data[`/repo/packages/${name}/package.json`] = JSON.stringify({ name: `private-${name}`, exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } } });
    data[`/repo/packages/${name}/README.md`] = `# ${name}`;
    for (const entry of ["index", "core"]) for (const suffix of ["js", "d.ts"])
      data[`/repo/packages/${name}/dist/${entry}.${suffix}`] = "export {};\n";
  }
  const fs = JSON.parse(data["/repo/packages/safe-fs/package.json"]!);
  fs.exports["./core"] = { types: "./dist/core.d.ts", import: "./dist/core.js" };
  data["/repo/packages/safe-fs/package.json"] = JSON.stringify(fs);
  const volume = Volume.fromJSON(data);
  const bundle = vi.fn(async (_settings: BuildOptions) => ({ outputFiles: [] as { path: string; contents: Uint8Array }[] }));
  return { volume, options: { rootDir: "/repo", version: "0.1.0", files: createFsFromVolume(volume).promises, bundle } };
}

it("keeps the public Node core when the explicit Workerd bundle is added", async () => {
  const { volume, options } = optionalLeftovers();
  const source = JSON.parse(volume.readFileSync("/repo/packages/safe-js/package.json", "utf8") as string);
  source.exports["./core"] = { types: "./dist/core.d.ts", import: "./dist/core.js" };
  source.exports["./workerd"] = { types: "./dist/workerd.d.ts", import: "./dist/workerd.js" };
  volume.writeFileSync("/repo/packages/safe-js/package.json", JSON.stringify(source));
  volume.writeFileSync("/repo/packages/safe-js/dist/workerd.d.ts", "export {};\n");
  const root = JSON.parse(volume.readFileSync("/repo/package.json", "utf8") as string);
  root.exports["./safe-js/core"] = { types: "./packages/safe-js/dist/core.d.ts", import: "./dist/shared/safe-js/core.js" };
  volume.writeFileSync("/repo/package.json", JSON.stringify(root));
  options.bundle.mockImplementation(async settings => ({
    outputFiles: Object.keys(settings.entryPoints ?? {}).map(entry => ({
      path: path.join(settings.outdir!, entry + ".js"),
      contents: Buffer.from("export const platform = " + JSON.stringify(settings.conditions?.includes("workerd") ? "workerd" : "node") + ";\n"),
    })),
  }));
  await packageSafeLibraries({ ...options, outDir: "/output" });
  const published = JSON.parse(volume.readFileSync("/output/safe-js/package.json", "utf8") as string);
  const core = published.exports["./core"].import;
  const workerd = published.exports["./workerd"].import;
  expect(volume.readFileSync(path.join("/output/safe-js", core), "utf8")).toContain('platform = "node"');
  expect(volume.readFileSync(path.join("/output/safe-js", workerd), "utf8")).toContain('platform = "workerd"');
  expect(published.dependencies["@poe-platform/safe-fs"]).toBe("0.1.0");
});

it("publishes portable SafeJS root and subpaths despite legacy SDK browser prohibitions", async () => {
  const { volume, options } = optionalLeftovers();
  const source = JSON.parse(readFileSync(new URL("../packages/safe-js/package.json", import.meta.url), "utf8"));
  delete source.bin;
  volume.writeFileSync("/repo/packages/safe-js/dist/workerd.d.ts", "export * from \"./core.js\";\nexport interface WorkerBinding { readonly name: string; }\n");
  source.exports = Object.fromEntries(Object.entries(source.exports).filter(([key]) => [".", "./core", "./modules/fs"].includes(key)));
  volume.writeFileSync("/repo/packages/safe-js/package.json", JSON.stringify(source));
  const root = JSON.parse(volume.readFileSync("/repo/package.json", "utf8") as string);
  root.exports["./safe-js"].browser = null;
  root.exports["./safe-js/core"] = { types: "./packages/safe-js/dist/core.d.ts", browser: null, import: "./packages/safe-js/dist/core.js" };
  volume.writeFileSync("/repo/package.json", JSON.stringify(root));
  for (const entry of ["core", "modules/fs"]) {
    volume.mkdirSync(path.dirname(`/repo/packages/safe-js/dist/${entry}.js`), { recursive: true });
    for (const suffix of ["js", "d.ts"]) volume.writeFileSync(`/repo/packages/safe-js/dist/${entry}.${suffix}`, "export {};\n");
  }
  options.bundle.mockImplementation(async settings => ({ outputFiles:
    Object.keys((settings as BuildOptions).entryPoints ?? {}).filter(name => name.startsWith("portable/")).map(name => ({
      path: `/repo/packages/safe-js/dist/${name}.js`, contents: Buffer.from("export const portable = true;\n"),
    })) }));
  await packageSafeLibraries({ ...options, outDir: "/output" });
  const published = JSON.parse(volume.readFileSync("/output/safe-js/package.json", "utf8") as string);
  for (const [route, entry] of [[".", "core"], ["./core", "core"], ["./modules/fs", "modules/fs"]]) {
    const target = published.exports[route];
    for (const condition of ["workerd", "browser"]) {
      expect(target[condition]).toBe(`./dist/safe-js/portable/${entry}.js`);
      const declaration = route === "." && condition === "workerd" ? "workerd" : entry;
      expect(target.types[condition]).toBe(`./dist/safe-js/${declaration}.d.ts`);
      if (declaration === "workerd") expect(volume.readFileSync(`/output/safe-js/${target.types[condition].slice(2)}`, "utf8")).toContain("interface WorkerBinding");
      expect(volume.readFileSync(`/output/safe-js/${target[condition].slice(2)}`, "utf8")).toContain("portable = true");
      expect(Object.keys(target).indexOf(condition)).toBeLessThan(Object.keys(target).indexOf("import"));
    }
  }
  const recipe = options.bundle.mock.calls.map(([settings]) => settings as BuildOptions)
    .find(settings => Object.hasOwn(settings.entryPoints ?? {}, "portable/core"))!;
  expect(recipe.platform).toBe("browser");
  expect(recipe.conditions).toEqual(["workerd"]);
});
