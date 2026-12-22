import path from "node:path";
import { fs, vol } from "memfs";
import { beforeEach, expect, it, vi } from "vitest";
import { stageRootPackage } from "./stage-root-package.mjs";

vi.mock("node:fs", async () => {
  const memory = await import("memfs");
  return { ...memory.fs, default: { ...memory.fs, cpSync(source: string, target: string) {
    if (memory.fs.statSync(source).isFile()) memory.fs.copyFileSync(source, target);
    else memory.vol.fromJSON(Object.fromEntries(Object.entries(memory.vol.toJSON(source))
      .map(([filename, contents]) => [target + filename.slice(source.length), contents])));
  } } };
});

const manifest = {
  name: "poe-code", version: "19.0.0", type: "module",
  main: "./dist/index.js", types: "./dist/index.d.ts",
  bin: { poe: "dist/bin.cjs" },
  exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" }, "./node": { browser: null, default: "./dist/node.js" } },
  imports: { "#platform": { types: "./dist/platform.d.ts", default: null } },
  files: ["dist", "packages/worker/dist", "!**/*.js.map"],
  dependencies: { internal: "npm:@private/internal@1.0.0", public: "2.0.0" },
  bundleDependencies: ["internal"],
  workspaces: ["packages/*"], scripts: { prepack: "build" }, devDependencies: { typescript: "6.0.0" }
};
const dependencies = [
  { location: "node_modules/internal", path: "/repo/node_modules/internal", to: ["node_modules/public"], dependencies: { public: "2.0.0" } },
  { location: "node_modules/public", path: "/repo/node_modules/public", to: [], dependencies: {} }
];

beforeEach(() => {
  vol.reset();
  vol.fromJSON({
    "/repo/package.json": JSON.stringify(manifest),
    "/repo/README.md": "Public documentation",
    "/repo/LICENSE": "License",
    "/repo/dist/index.js": 'export { value } from "../packages/worker/dist/index.js";',
    "/repo/dist/index.d.ts": 'export { value } from "internal";',
    "/repo/dist/bin.cjs": 'import("./index.js");',
    "/repo/dist/node.js": "export {};",
    "/repo/dist/platform.d.ts": "export {};",
    "/repo/dist/index.js.map": "debug",
    "/repo/packages/worker/dist/index.js": 'export { value } from "internal";',
    "/repo/node_modules/internal/package.json": JSON.stringify({ name: "@private/internal", version: "1.0.0", main: "index.js" }),
    "/repo/node_modules/internal/index.js": "exports.value = 42;",
    "/repo/node_modules/internal/index.d.ts": "export declare const value: number;",
    "/repo/node_modules/internal/LICENSE": "Dependency license",
    "/repo/node_modules/internal/index.js.map": "debug",
    "/repo/node_modules/internal/node_modules/unrelated/index.js": "unrelated peer",
    "/repo/node_modules/public/package.json": JSON.stringify({ name: "public", version: "2.0.0" }),
    "/repo/node_modules/public/index.js": "exports.shared = {};"
  });
});

it("publishes installed npm tarball dependencies as exact versions for npm 12", async () => {
  fs.writeFileSync("/repo/package.json", JSON.stringify({
    ...manifest,
    dependencies: { ...manifest.dependencies, public: "https://registry.npmjs.org/public/-/public-2.0.0.tgz" }
  }));
  await stageRootPackage("/repo", "/stage", dependencies);
  for (const filename of ["/stage/package.json", "/stage/dist/package.json"]) {
    const published = JSON.parse(fs.readFileSync(filename, "utf8").toString());
    expect(published.dependencies).toEqual({ public: "2.0.0" });
  }
  expect(JSON.parse(fs.readFileSync("/repo/package.json", "utf8").toString()).dependencies.public)
    .toBe("https://registry.npmjs.org/public/-/public-2.0.0.tgz");
});

it("resolves canonical peers once instead of installing an additional tarball dependency", async () => {
  fs.writeFileSync("/repo/package.json", JSON.stringify({
    ...manifest,
    dependencies: { ...manifest.dependencies, public: "https://registry.npmjs.org/public/-/public-2.0.0.tgz" },
    peerDependencies: { public: "2.0.0" }
  }));
  await stageRootPackage("/repo", "/stage", dependencies);
  for (const filename of ["/stage/package.json", "/stage/dist/package.json"]) {
    const published = JSON.parse(fs.readFileSync(filename, "utf8").toString());
    expect(published.dependencies).toEqual({ public: "2.0.0" });
    expect(published.peerDependencies).toEqual({ public: "2.0.0" });
  }
  expect(fs.existsSync("/stage/dist/node_modules/public")).toBe(false);
});

it.each(["@poe-code/safe-fs", "@poe-platform/safe-fs"])("migrates nested %s consumers to the canonical peer", async name => {
  const nested = "node_modules/internal/node_modules/" + name;
  const originalRuntime = `export { FsError } from "${name}/runtime-core";`;
  const originalTypes = `export type FS = import("${name}/contracts").FuseFileSystem;`;
  vol.fromJSON({
    "/repo/package.json": JSON.stringify({ ...manifest,
      dependencies: { ...manifest.dependencies, "@poe-platform/safe-fs": "https://registry.npmjs.org/@poe-platform/safe-fs/-/safe-fs-1.0.43.tgz", [name]: "https://registry.npmjs.org/@poe-platform/safe-fs/-/safe-fs-1.0.43.tgz" },
      peerDependencies: { "@poe-platform/safe-fs": "1.0.115" } }),
    "/repo/node_modules/internal/package.json": JSON.stringify({ name: "@private/internal", dependencies: { [name]: "1.0.0" } }),
    "/repo/node_modules/internal/index.js": originalRuntime,
    "/repo/node_modules/internal/index.d.ts": originalTypes,
    ["/repo/" + nested + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-fs", version: "1.0.0" }),
    ["/repo/" + nested + "/core.js"]: "export class FsError extends Error {}"
  });
  await stageRootPackage("/repo", "/stage", [
    { ...dependencies[0], dependencies: { [name]: "1.0.0" }, to: [nested] },
    { location: nested, path: "/repo/" + nested, dependencies: {}, to: [] },
    dependencies[1]
  ]);
  expect(fs.existsSync("/stage/dist/" + nested)).toBe(false);
  for (const filename of ["/stage/package.json", "/stage/dist/package.json"]) {
    const published = JSON.parse(fs.readFileSync(filename, "utf8").toString());
    expect(published.dependencies).toEqual({ public: "2.0.0" });
    expect(published.peerDependencies).toEqual({ "@poe-platform/safe-fs": "1.0.115" });
  }
  expect(fs.readFileSync("/stage/dist/node_modules/internal/index.js", "utf8"))
    .toBe('export { FsError } from "@poe-platform/safe-fs/core";');
  expect(fs.readFileSync("/stage/dist/node_modules/internal/index.d.ts", "utf8"))
    .toBe('export type FS = import("@poe-platform/safe-fs/contracts").FuseFileSystem;');
  expect(JSON.parse(fs.readFileSync("/stage/dist/node_modules/internal/package.json", "utf8").toString()).dependencies)
    .toEqual({ "@poe-platform/safe-fs": "1.0.115" });
  expect(fs.readFileSync("/repo/node_modules/internal/index.js", "utf8")).toBe(originalRuntime);
  expect(fs.readFileSync("/repo/node_modules/internal/index.d.ts", "utf8")).toBe(originalTypes);
  expect(fs.existsSync("/repo/" + nested + "/core.js")).toBe(true);
});

it("stages a public root with one dependency tree shared by dist and workspace outputs", async () => {
  const original = vol.toJSON();
  await stageRootPackage("/repo", "/stage", dependencies);
  const published = JSON.parse(fs.readFileSync("/stage/package.json", "utf8").toString());
  expect(published.dependencies).toEqual({ public: "2.0.0" });
  for (const field of ["bundleDependencies", "workspaces", "scripts", "devDependencies"]) expect(published).not.toHaveProperty(field);
  expect(published.exports).toEqual({ ".": { types: "./dist/dist/index.d.ts", import: "./dist/dist/index.js" }, "./node": { browser: null, default: "./dist/dist/node.js" } });
  expect(published.main).toBe("./dist/dist/index.js");
  expect(published.types).toBe("./dist/dist/index.d.ts");
  expect(published.bin).toEqual({ poe: "./dist/dist/bin.cjs" });
  expect(published.imports["#platform"]).toEqual({ types: "./dist/dist/platform.d.ts", default: null });
  expect(published.files).toEqual(["dist", "README.md", "LICENSE"]);
  const inner = JSON.parse(fs.readFileSync("/stage/dist/package.json", "utf8").toString());
  expect(inner.version).toBe("19.0.0");
  expect(inner.exports).toEqual(manifest.exports);
  expect(inner.imports).toEqual(manifest.imports);
  for (const filename of ["dist/index.js", "packages/worker/dist/index.js", "node_modules/internal/index.js", "node_modules/internal/index.d.ts", "node_modules/internal/LICENSE"]) {
    expect(fs.readFileSync(path.join("/stage/dist", filename), "utf8")).toBe(fs.readFileSync(path.join("/repo", filename), "utf8"));
  }
  expect(fs.existsSync("/stage/dist/node_modules/internal/node_modules/unrelated")).toBe(false);
  expect(fs.existsSync("/stage/dist/node_modules/public")).toBe(false);
  expect(fs.existsSync("/stage/dist/node_modules/internal/index.js.map")).toBe(false);
  expect(fs.existsSync("/stage/dist/dist/index.js.map")).toBe(false);
  for (const [filename, contents] of Object.entries(original)) expect(fs.readFileSync(filename, "utf8")).toBe(contents);
});

it("refuses stale workspace links instead of publishing a different dependency", async () => {
  fs.renameSync("/repo/node_modules/internal", "/repo/packages/internal");
  fs.symlinkSync("../packages/internal", "/repo/node_modules/internal");
  await expect(stageRootPackage("/repo", "/stage", dependencies)).rejects.toThrow("installed package");
  expect(fs.existsSync("/repo/packages/internal/index.js")).toBe(true);
});

it("retains a nested pinned version when the public dependency cannot replace it", async () => {
  const nested = "node_modules/internal/node_modules/public";
  vol.fromJSON({
    ["/repo/" + nested + "/package.json"]: JSON.stringify({ name: "public", version: "1.0.0" }),
    ["/repo/" + nested + "/index.js"]: "exports.version = 1;"
  });
  await stageRootPackage("/repo", "/stage", [
    { ...dependencies[0], dependencies: { public: "1.0.0" }, to: [nested] },
    { location: nested, path: "/repo/" + nested, dependencies: {}, to: [] },
    dependencies[1]
  ]);
  expect(fs.readFileSync("/stage/dist/" + nested + "/index.js", "utf8")).toBe("exports.version = 1;");
  expect(fs.existsSync("/stage/dist/node_modules/public")).toBe(false);
});

it.each([false, true])("copies an external package's dependency only when the embedded runtime also needs it: %s", async shared => {
  const native = "node_modules/public-native";
  vol.fromJSON({
    ["/repo/" + native + "/package.json"]: JSON.stringify({ name: "public-native", version: "2.0.0" }),
    ["/repo/" + native + "/binding.node"]: "native binary"
  });
  const { default: stagedFs } = await import("node:fs");
  const copy = vi.spyOn(stagedFs, "cpSync");
  try {
    await stageRootPackage("/repo", "/stage", [
      shared ? { ...dependencies[0], dependencies: { public: "2.0.0", "public-native": "2.0.0" },
        to: [...dependencies[0].to, native] } : dependencies[0],
      { ...dependencies[1], optionalDependencies: { "public-native": "2.0.0" }, to: [native] },
      { location: native, path: "/repo/" + native, dependencies: {}, to: [] }
    ]);
    expect(copy.mock.calls.some(([source]) => String(source).startsWith("/repo/" + native + "/"))).toBe(shared);
    expect(fs.existsSync("/stage/dist/" + native)).toBe(shared);
    expect(fs.readFileSync("/repo/" + native + "/binding.node", "utf8")).toBe("native binary");
  } finally {
    copy.mockRestore();
  }
});

it("does not overwrite an existing publication directory", async () => {
  fs.mkdirSync("/stage");
  fs.writeFileSync("/stage/owned", "existing");
  await expect(stageRootPackage("/repo", "/stage", dependencies)).rejects.toThrow("already exists");
  expect(fs.readFileSync("/stage/owned", "utf8")).toBe("existing");
});
