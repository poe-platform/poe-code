import { describe, expect, it } from "vitest";
import { isolatedLockfile, isolatedPackage, publicationManifest } from "./isolated-package.mjs";

const root = {
  name: "poe-code", version: "0.0.0", packageManager: "npm@11.6.0",
  workspaces: ["packages/*"], scripts: { posttest: "run-everything" },
  dependencies: { yaml: "2.9.0" },
  peerDependencies: { "@poe-platform/safe-fs": "^1.0.0" },
  devDependencies: { typescript: "5.9.3", "safe-bash-byte-engine": "*", "poe-code": "file:.", "@poe-platform/safe-fs": "file:packages/safe-fs" }
};
const packages = new Map([
  ["safe-bash-byte-codec-engine", { directory: "safe-bash-byte-codec-engine", manifest: {
    name: "safe-bash-byte-codec-engine", version: "0.0.1", private: true,
    scripts: { build: "build-codec", "test:unit": "test-codec" }
  } }],
  ["safe-bash-byte-engine", { directory: "safe-bash-byte-engine", manifest: {
    name: "safe-bash-byte-engine", version: "0.0.2", private: true,
    scripts: { build: "tsc", "test:unit": "test-bytes" },
    devDependencies: { "safe-bash-byte-codec-engine": "*" },
    exports: { ".": "./dist/index.js" }
  } }]
]);

describe("isolated package installation", () => {
  it("removes excluded workspace links without losing locked registry integrity", () => {
    const prepared = isolatedPackage(root, packages, "safe-bash-byte-engine", { tasks: {} });
    const lock = { lockfileVersion: 3, packages: {
      "": { name: root.name, workspaces: root.workspaces, devDependencies: root.devDependencies },
      "node_modules/typescript": { version: "5.9.3", integrity: "sha512-locked", resolved: "https://registry.npmjs.org/typescript/-/typescript-5.9.3.tgz" },
      "node_modules/safe-bash-byte-engine": { resolved: "packages/safe-bash-byte-engine", link: true },
      "node_modules/safe-bash-byte-codec-engine": { resolved: "packages/safe-bash-byte-codec-engine", link: true },
      "packages/safe-bash-byte-engine": { version: "0.0.2", devDependencies: { "safe-bash-byte-codec-engine": "*" } },
      "packages/safe-bash-byte-codec-engine": { version: "0.0.1" }
    } };
    const isolated = isolatedLockfile(lock, prepared.root, "safe-bash-byte-engine", prepared.manifest);
    expect(isolated.packages["node_modules/safe-bash-byte-codec-engine"]).toBeUndefined();
    expect(isolated.packages["packages/safe-bash-byte-codec-engine"]).toBeUndefined();
    expect(isolated.packages["node_modules/typescript"]).toEqual(lock.packages["node_modules/typescript"]);
    expect(isolated.packages["node_modules/safe-bash-byte-engine"]).toEqual(lock.packages["node_modules/safe-bash-byte-engine"]);
    expect(isolated.packages[""].workspaces).toEqual(prepared.root.workspaces);
    expect(isolated.packages[""].devDependencies).toEqual({ typescript: "5.9.3" });
    expect(isolated.packages["packages/safe-bash-byte-engine"].devDependencies).toEqual(prepared.manifest.devDependencies);
    expect(lock.packages["node_modules/safe-bash-byte-codec-engine"].link).toBe(true);
  });

  it("installs only the selected workspace and published dependency versions", () => {
    const prepared = isolatedPackage(root, packages, "safe-bash-byte-engine", { tasks: {
      build: { dependsOn: ["^build"], outputs: ["dist/**"] },
      "safe-bash-byte-engine#test:unit": { dependsOn: ["^build"], cache: false }
    } });
    expect(prepared.root.workspaces).toEqual(["packages/safe-bash-byte-engine"]);
    expect(prepared.root.scripts).toEqual({});
    expect(prepared.root.peerDependencies).toBeUndefined();
    expect(prepared.root.devDependencies).toEqual({ typescript: "5.9.3" });
    expect(prepared.manifest.devDependencies).toEqual({
      "safe-bash-byte-codec-engine": "npm:@poe-platform/safe-bash-byte-codec-engine@0.0.1"
    });
    expect(prepared.turbo.tasks.build.dependsOn).toEqual([]);
    expect(prepared.turbo.tasks["test:unit"].dependsOn).toEqual(["build"]);
    expect(prepared.turbo.tasks["test:unit"].cache).toBe(false);
    expect(root.workspaces).toEqual(["packages/*"]);
    expect(packages.get("safe-bash-byte-engine")!.manifest.devDependencies).toEqual({ "safe-bash-byte-codec-engine": "*" });
  });

  it("preserves a consumer's existing published pin", () => {
    const pinned = new Map(packages);
    pinned.set("safe-bash-byte-engine", { directory: "safe-bash-byte-engine", manifest: {
      ...packages.get("safe-bash-byte-engine")!.manifest,
      devDependencies: { "safe-bash-byte-codec-engine": "npm:@poe-platform/safe-bash-byte-codec-engine@0.0.0" }
    } });
    expect(isolatedPackage(root, pinned, "safe-bash-byte-engine", { tasks: {} }).manifest.devDependencies)
      .toEqual(pinned.get("safe-bash-byte-engine")!.manifest.devDependencies);
  });

  it("pins a local dependency range to its declared minimum version", () => {
    const ranged = new Map(packages);
    ranged.set("safe-bash-byte-engine", { directory: "safe-bash-byte-engine", manifest: {
      ...packages.get("safe-bash-byte-engine")!.manifest,
      devDependencies: { "safe-bash-byte-codec-engine": "^0.0.1" }
    } });
    expect(isolatedPackage(root, ranged, "safe-bash-byte-engine", { tasks: {} }).manifest.devDependencies)
      .toEqual({ "safe-bash-byte-codec-engine": "npm:@poe-platform/safe-bash-byte-codec-engine@0.0.1" });
  });
});

describe("GitHub publication manifests", () => {
  it("installs published dependencies instead of claiming missing workspace bundles", () => {
    const pkg = { ...packages.get("safe-bash-byte-engine")!, manifest: {
      ...packages.get("safe-bash-byte-engine")!.manifest,
      dependencies: { "safe-bash-byte-codec-engine": "*" },
      bundleDependencies: ["safe-bash-byte-codec-engine"]
    } };
    const published = publicationManifest(pkg, packages, []);
    expect(published.bundleDependencies).toBeUndefined();
    expect(published.dependencies["safe-bash-byte-codec-engine"])
      .toBe("npm:@poe-platform/safe-bash-byte-codec-engine@0.0.1");
    expect(publicationManifest({ ...pkg, directory: "safe-bash" }, packages, []).bundleDependencies)
      .toEqual(["safe-bash-byte-codec-engine"]);
  });

  it("ships a scoped package and promotes emitted runtime imports to dependencies", () => {
    const pkg = packages.get("safe-bash-byte-engine")!;
    const published = publicationManifest(pkg, packages, ["safe-bash-byte-codec-engine/escapes"]);
    expect(published.name).toBe("@poe-platform/safe-bash-byte-engine");
    expect(published.private).toBeUndefined();
    expect(published.publishConfig).toEqual({ registry: "https://npm.pkg.github.com" });
    expect(published.dependencies).toEqual({
      "safe-bash-byte-codec-engine": "npm:@poe-platform/safe-bash-byte-codec-engine@0.0.1"
    });
    expect(published.exports).toEqual(pkg.manifest.exports);
  });

  it("rejects undeclared runtime dependencies instead of publishing broken packages", () => {
    expect(() => publicationManifest(packages.get("safe-bash-byte-engine")!, packages, ["undeclared/runtime"]))
      .toThrow("Undeclared runtime dependency: undeclared");
  });

  it("ignores relative, built-in, and private imports", () => {
    expect(publicationManifest(packages.get("safe-bash-byte-engine")!, packages,
      ["./local.js", "node:fs", "#byte-codec-wasm"]).dependencies).toEqual({});
  });
});
