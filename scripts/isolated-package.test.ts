import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { fs as memoryFs, vol } from "memfs";
import { compare } from "semver";
import { isolatedLockfile, isolatedPackage, publicationManifest } from "./isolated-package.mjs";
import { canonicalizeBundledFilesystem, materializeBundledDependencies, normalizeSharedRuntimes } from "../packages/safe-bash/scripts/pack-dependencies.mjs";
import { pruneSharedRuntimeLock } from "../packages/safe-bash/scripts/shared-runtime-lock.mjs";
import * as moduleSpecifiers from "./module-specifiers.mjs";

vi.mock("node:fs", async () => ({ default: { ...(await import("memfs")).fs, cpSync: vi.fn() } }));
vi.mock("node:child_process", async importOriginal => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, execFileSync: vi.fn(actual.execFileSync) };
});

const root = {
  name: "poe-code", version: "0.0.0", packageManager: "npm@11.6.0",
  workspaces: ["packages/*"], scripts: { posttest: "run-everything" },
  dependencies: { yaml: "2.9.0" },
  peerDependencies: { "@poe-platform/safe-fs": "^1.0.0" },
  devDependencies: { typescript: "5.9.3", "safe-bash-byte-engine": "*", "poe-code": "file:.", "@poe-platform/safe-fs": "file:packages/safe-fs" }
};
const packages = new Map<string, { directory: string; manifest: Record<string, unknown> }>([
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
  it("applies the selected package's overrides at the installation root", () => {
    const selected = structuredClone(packages);
    const overrides = {
      "safe-bash-byte-codec-engine": "npm:@poe-platform/safe-bash-byte-codec-engine@0.0.1",
      "@poe-code/safe-js": {
        "@poe-platform/safe-fs@1.0.43": "https://registry.npmjs.org/@poe-platform/safe-fs/-/safe-fs-1.0.43.tgz"
      }
    };
    selected.get("safe-bash-byte-engine")!.manifest.overrides = overrides;
    const prepared = isolatedPackage({ ...root, overrides: { esbuild: "0.28.1" } }, selected,
      "safe-bash-byte-engine", { tasks: {} });
    expect(prepared.root.overrides).toEqual({ esbuild: "0.28.1", ...overrides });
    expect(prepared.manifest.overrides).toEqual(overrides);
  });
  it.each(["safe-bash-byte-codec-engine", "safe-bash-byte-codec-engine@0.0.1", "@poe-platform/safe-bash-byte-codec-engine@^0.0.1"])("removes root overrides for excluded internal dependency %s", selector => {
    const prepared = isolatedPackage({ ...root,
      dependencies: { ...root.dependencies, "safe-bash-byte-codec-engine": "npm:@poe-platform/safe-bash-byte-codec-engine@0.0.1" },
      overrides: { [selector]: "$safe-bash-byte-codec-engine", "safe-bash-byte-engine": "0.0.1", "esbuild@0.28.1": "0.28.1" }
    }, packages, "safe-bash-byte-engine", { tasks: {} });
    expect(prepared.root.overrides).toEqual({ "esbuild@0.28.1": "0.28.1" });
  });
  it("does not override the selected workspace with its published root pin", () => {
    const prepared = isolatedPackage({ ...root,
      dependencies: { ...root.dependencies, "safe-bash-byte-engine": "npm:@poe-platform/safe-bash-byte-engine@0.0.2" },
      overrides: { "safe-bash-byte-engine": "$safe-bash-byte-engine" }
    }, packages, "safe-bash-byte-engine", { tasks: {} });
    expect(prepared.root.overrides).toEqual({});
  });
  it("removes canonical published root runtimes without changing the selected package's older filesystem", () => {
    const catalogue = structuredClone(packages);
    catalogue.set("@poe-code/safe-fs", { directory: "safe-fs", manifest: { name: "@poe-code/safe-fs", version: "1.0.0" } });
    catalogue.get("safe-bash-byte-engine")!.manifest.devDependencies = { "@poe-code/safe-fs": "npm:@poe-platform/safe-fs@1.0.0" };
    const prepared = isolatedPackage({ ...root, dependencies: { yaml: "2.9.0", "@poe-platform/safe-fs": "1.0.1" } }, catalogue, "safe-bash-byte-engine", { tasks: {} });
    expect(prepared.root.dependencies).toEqual({ yaml: "2.9.0" });
    expect(prepared.manifest.devDependencies["@poe-code/safe-fs"]).toBe("npm:@poe-platform/safe-fs@1.0.0");
  });
  it("fingerprints only the selected package's root-located script tests", () => {
    const selected = structuredClone(packages);
    selected.get("safe-bash-byte-engine")!.manifest.poeCode = { scriptTests: ["scripts/byte-worker.test.ts"] };
    selected.get("safe-bash-byte-codec-engine")!.manifest.poeCode = { scriptTests: ["scripts/codec-worker.test.ts"] };
    const prepared = isolatedPackage(root, selected, "safe-bash-byte-engine", { tasks: {
      "safe-bash-byte-engine#test:unit": { inputs: ["$TURBO_DEFAULT$", "$TURBO_ROOT$/scripts/byte.fixture.ts"] }
    } });
    expect(prepared.turbo.tasks["test:unit"].inputs).toContain("$TURBO_ROOT$/scripts/byte.fixture.ts");
    for (const input of ["scripts/*.fixture.*", "scripts/fixtures/**", "tests/helpers/**"]) {
      expect(prepared.turbo.tasks["test:unit"].inputs).not.toContain("$TURBO_ROOT$/" + input);
    }
    expect(prepared.turbo.tasks["test:unit"].inputs).toContain("$TURBO_ROOT$/scripts/byte-worker.test.ts");
    expect(prepared.turbo.tasks["test:unit"].inputs).toContain("$TURBO_ROOT$/vitest.package-scripts.config.ts");
    expect(prepared.turbo.tasks["test:unit"].inputs).not.toContain("$TURBO_ROOT$/scripts/codec-worker.test.ts");
    expect(prepared.turbo.tasks["test:unit"].dependsOn).toEqual(["build"]);
  });
  it("loads before dependencies are installed", async () => {
    const actualFs = await vi.importActual<typeof import("node:fs")>("node:fs");
    const source = actualFs.readFileSync(new URL("./isolated-package.mjs", import.meta.url));
    const specifier = "data:text/javascript;base64," + source.toString("base64");
    expect(execFileSync(process.execPath, ["--input-type=module"], {
      input: `const { isolatedPackage } = await import(${JSON.stringify(specifier)}); console.log(typeof isolatedPackage);`,
      encoding: "utf8"
    }).trim()).toBe("function");
  });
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

  it("forgets inherited published runtime placement while preserving external tool locks", () => {
    const selected = "packages/safe-bash-command-fold";
    const manifest = { name: "safe-bash-command-fold", devDependencies: {
      "safe-bash-contracts": "npm:@poe-platform/safe-bash-contracts@0.0.2"
    } };
    const records = {
      "": { workspaces: [selected] }, [selected]: manifest,
      "node_modules/safe-bash-contracts": { name: "@poe-platform/safe-bash-contracts", version: "0.0.3" },
      [selected + "/node_modules/safe-bash-contracts"]: { name: "@poe-platform/safe-bash-contracts", version: "0.0.2" },
      "node_modules/stream/node_modules/safe-bash-contracts": { name: "@poe-platform/safe-bash-contracts", version: "0.0.2" },
      "node_modules/@poe-platform/safe-fs": { version: "1.0.0" },
      "node_modules/@poe-platform/safe-fs/node_modules/saxes": { version: "6.0.0" },
      "node_modules/typescript": { version: "5.9.3", integrity: "sha512-locked" }
    };
    const isolated = isolatedLockfile({ lockfileVersion: 3, packages: records },
      { workspaces: [selected] }, "safe-bash-command-fold", manifest);
    expect(Object.keys(isolated.packages).sort()).toEqual(["", "node_modules/typescript", selected]);
    expect(isolated.packages["node_modules/typescript"]).toEqual(records["node_modules/typescript"]);
    expect(records[selected + "/node_modules/safe-bash-contracts"]).toHaveProperty("version", "0.0.2");
  });

  it("removes an excluded root npm pin before resolving a scoped transitive alias", () => {
    const selected = "packages/safe-js";
    const manifest = { name: "@poe-code/safe-js", dependencies: { "tiny-mcp-client": "npm:@poe-platform/tiny-mcp-client@0.1.1" } };
    const records = {
      "": { dependencies: { "tiny-stdio-mcp-server": "https://registry.npmjs.org/tiny-stdio-mcp-server/-/tiny-stdio-mcp-server-0.1.35.tgz", typescript: "5.9.3" } },
      [selected]: manifest,
      "node_modules/tiny-stdio-mcp-server": { version: "0.1.35" },
      "node_modules/tiny-stdio-mcp-server/node_modules/toolcraft-schema": { version: "0.0.969" },
      "node_modules/typescript": { version: "5.9.3", integrity: "sha512-locked" }
    };
    const isolated = isolatedLockfile({ lockfileVersion: 3, packages: records },
      { workspaces: [selected], dependencies: { typescript: "5.9.3" } }, "safe-js", manifest);
    expect(Object.keys(isolated.packages).sort()).toEqual(["", "node_modules/typescript", selected]);
    expect(isolated.packages["node_modules/typescript"]).toEqual(records["node_modules/typescript"]);
  });

  it.each([false, true])("refreshes registry closure only when workspace pruning breaks it: complete=%s", complete => {
    const selected = "packages/remote-execution";
    const safeFs = selected + "/node_modules/@poe-code/safe-fs";
    const parent = selected + "/node_modules/handle-consumer";
    const manifest = { name: "@poe-code/remote-execution", dependencies: {
      "@poe-code/safe-fs": "npm:@poe-platform/safe-fs@1.0.1", "handle-consumer": "1.0.0"
    } };
    const records: Record<string, Record<string, unknown>> = {
      "": { workspaces: [selected] }, [selected]: manifest,
      "node_modules/@poe-code/xml-ast": { link: true, resolved: "packages/xml-ast" },
      "packages/xml-ast": { version: "0.0.1" },
      // A parent listed first must also refresh when its dependency is invalidated later.
      [parent]: { version: "1.0.0", integrity: "sha512-parent", dependencies: manifest.dependencies },
      [safeFs]: { version: "1.0.1", integrity: "sha512-filesystem",
        dependencies: { "@poe-code/xml-ast": "npm:@poe-platform/xml-ast@0.0.1" } },
      "node_modules/saxes": { version: "6.0.0", integrity: "sha512-parser" },
      "node_modules/platform-tool": { version: "1.0.0", integrity: "sha512-tool",
        optionalDependencies: { "unavailable-platform": "1.0.0" } }
    };
    if (complete) records[safeFs + "/node_modules/@poe-code/xml-ast"] = {
      version: "0.0.1", integrity: "sha512-xml", dependencies: { saxes: "6.0.0" }
    };
    const isolated = isolatedLockfile({ lockfileVersion: 3, packages: records },
      { workspaces: [selected] }, "remote-execution", manifest);
    expect(isolated.packages[safeFs]).toEqual(complete ? records[safeFs] : undefined);
    expect(isolated.packages[parent]).toEqual(complete ? records[parent] : undefined);
    expect(isolated.packages["node_modules/saxes"]).toEqual(records["node_modules/saxes"]);
    expect(isolated.packages["node_modules/platform-tool"]).toEqual(records["node_modules/platform-tool"]);
    if (complete) expect(isolated.packages[safeFs + "/node_modules/@poe-code/xml-ast"])
      .toEqual(records[safeFs + "/node_modules/@poe-code/xml-ast"]);
    expect(isolated.packages[selected]).toEqual(manifest);
    expect(records[safeFs]).toHaveProperty("integrity", "sha512-filesystem");
  });

  it("installs only the selected workspace and published dependency versions", () => {
    const prepared = isolatedPackage(root, packages, "safe-bash-byte-engine", { tasks: {
      build: { dependsOn: ["^build"], outputs: ["dist/**"] },
      lint: { inputs: ["$TURBO_DEFAULT$", "$TURBO_ROOT$/eslint.config.js"] },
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
    expect(prepared.turbo.tasks.lint).toEqual({
      inputs: ["$TURBO_DEFAULT$", "$TURBO_ROOT$/eslint.config.js"],
      dependsOn: ["build"]
    });
    expect(prepared.turbo.tasks["test:unit"].dependsOn).toEqual(["build"]);
    expect(prepared.turbo.tasks["test:unit"].cache).toBe(false);
    expect(root.workspaces).toEqual(["packages/*"]);
    expect(packages.get("safe-bash-byte-engine")!.manifest.devDependencies).toEqual({ "safe-bash-byte-codec-engine": "*" });
  });

  it("installs main's published dependencies before enabling publication bundles", () => {
    const manifest = { name: "@poe-platform/safe-bash", bundleDependencies: true, bundledDependencies: true,
      dependencies: { "@poe-platform/safe-fs": "1.0.1" } };
    const main = new Map([[manifest.name, { directory: "safe-bash", manifest }]]);
    const prepared = isolatedPackage(root, main, "safe-bash", { tasks: {} });
    expect(prepared.manifest.bundleDependencies).toBeUndefined();
    expect(prepared.manifest.bundledDependencies).toBeUndefined();
    expect(prepared.manifest.dependencies).toEqual(manifest.dependencies);
    expect(manifest.bundleDependencies).toBe(true);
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
  it("keeps bundled Safe Bash runtime dependencies out of devDependencies", () => {
    const pkg = { directory: "safe-bash", manifest: {
      name: "@poe-platform/safe-bash", version: "1.0.1", bundleDependencies: true,
      dependencies: { yaml: "2.9.0" },
      devDependencies: { yaml: "2.9.0", "safe-bash-byte-codec-engine": "*", typescript: "5.9.3" }
    } };
    const published = publicationManifest(pkg, packages, ["safe-bash-byte-codec-engine/escapes"]);
    expect(published.bundleDependencies).toBe(true);
    expect(published.dependencies).toEqual({ yaml: "2.9.0",
      "safe-bash-byte-codec-engine": "npm:@poe-platform/safe-bash-byte-codec-engine@0.0.1" });
    expect(published.devDependencies).toEqual({ typescript: "5.9.3" });
    expect(pkg.manifest.devDependencies).toEqual({ yaml: "2.9.0", "safe-bash-byte-codec-engine": "*", typescript: "5.9.3" });
    expect(publicationManifest({ ...pkg, directory: "another-package" }, packages,
      ["safe-bash-byte-codec-engine/escapes"]).devDependencies).toEqual({
      yaml: "2.9.0", "safe-bash-byte-codec-engine": "npm:@poe-platform/safe-bash-byte-codec-engine@0.0.1", typescript: "5.9.3"
    });
  });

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

  it("keeps installation overrides out of the published manifest", () => {
    const pkg = { ...packages.get("safe-bash-byte-engine")! };
    pkg.manifest = { ...pkg.manifest, overrides: {
      "@poe-platform/safe-fs@1.0.115": "https://registry.npmjs.org/@poe-platform/safe-fs/-/safe-fs-1.0.115.tgz"
    } };
    expect(publicationManifest(pkg, packages, [])).not.toHaveProperty("overrides");
    expect(pkg.manifest).toHaveProperty("overrides");
  });

  it("ignores relative, built-in, and private imports", () => {
    expect(publicationManifest(packages.get("safe-bash-byte-engine")!, packages,
      ["./local.js", "node:fs", "cloudflare:workers", "#byte-codec-wasm"]).dependencies).toEqual({});
  });
});

describe("ordinary shared runtime lock pruning", () => {
  const contracts = "safe-bash-contracts", io = "safe-bash-io-engine";
  const canonical = "node_modules/" + contracts;
  const nested = "node_modules/command/node_modules/" + contracts;
  const catalogue = new Map<string, { directory: string; manifest: Record<string, unknown> }>([
    ["safe-bash", { directory: "safe-bash", manifest: { name: "@poe-platform/safe-bash", devDependencies: {
      [contracts]: "npm:@poe-platform/" + contracts + "@0.0.3",
      [io]: "npm:@poe-platform/" + io + "@0.0.2"
    } } }],
    [contracts, { directory: contracts, manifest: { name: contracts } }],
    [io, { directory: io, manifest: { name: io } }]
  ]);
  const record = (name: string, version: string) => ({ name: "@poe-platform/" + name, version,
    resolved: `https://npm.pkg.github.com/download/@poe-platform/${name}/${version}/archive`, integrity: "sha512-receipt" });
  const fixture = () => ({ lockfileVersion: 3, packages: {
    "": { workspaces: ["packages/safe-bash"] },
    "packages/safe-bash": catalogue.get("safe-bash")!.manifest,
    [canonical]: record(contracts, "0.0.3"),
    ["node_modules/" + io]: record(io, "0.0.2"),
    "node_modules/command": { dependencies: { [contracts]: "npm:@poe-platform/" + contracts + "@0.0.2" } },
    [nested]: record(contracts, "0.0.2"),
    [nested + "/node_modules/ordinary"]: { version: "1.0.0" },
    "node_modules/ordinary": { version: "2.0.0" }
  } as Record<string, Record<string, unknown>> });

  it("removes ordinary duplicate trees without rewriting retained requirements or records", () => {
    const lock = fixture(), before = structuredClone(lock);
    pruneSharedRuntimeLock(lock, catalogue, compare);
    delete before.packages[nested];
    delete before.packages[nested + "/node_modules/ordinary"];
    expect(lock).toEqual(before);
  });

  it.each(["newer", "identity", "registry identity"])("rejects a retained parent's %s boundary without changing the lock", failure => {
    const lock = fixture();
    lock.packages[nested] = record(contracts, "0.0.4");
    if (failure === "identity") lock.packages[nested] = record(io, "0.0.1");
    if (failure === "registry identity") lock.packages[nested] = { ...record(contracts, "0.0.2"), resolved: record(io, "0.0.1").resolved };
    const before = structuredClone(lock);
    expect(() => pruneSharedRuntimeLock(lock, catalogue, compare)).toThrow(failure === "newer" ? "newer" : "identity");
    expect(lock).toEqual(before);
  });

  it("rejects a newer hoisted root requirement when the selected pin is workspace-local", () => {
    const lock = fixture();
    lock.packages["packages/safe-bash/" + canonical] = record(contracts, "0.0.3");
    lock.packages[canonical] = record(contracts, "0.0.4");
    lock.packages[""].dependencies = { [contracts]: "npm:@poe-platform/" + contracts + "@0.0.4" };
    const before = structuredClone(lock);
    expect(() => pruneSharedRuntimeLock(lock, catalogue, compare)).toThrow("newer");
    expect(lock).toEqual(before);
  });

  it("discards hidden newer records only inside an independently approved removal root", () => {
    const lock = fixture(), discarded = "node_modules/command/node_modules/" + io;
    lock.packages[discarded] = record(io, "0.0.1");
    lock.packages[discarded + "/node_modules/" + contracts] = record(contracts, "0.0.99");
    pruneSharedRuntimeLock(lock, catalogue, compare);
    expect(lock.packages[discarded]).toBeUndefined();
    expect(lock.packages[discarded + "/node_modules/" + contracts]).toBeUndefined();
    expect(lock.packages[canonical]).toEqual(record(contracts, "0.0.3"));
  });

  it.each([{ inBundle: true }, { link: true }, { integrity: undefined }, { resolved: undefined }])(
    "leaves ambiguous and bundled trees for installed validation: %j", metadata => {
      const lock = fixture();
      Object.assign(lock.packages[nested], metadata);
      lock.packages[nested + "/node_modules/" + io] = record(io, "0.0.99");
      const before = structuredClone(lock);
      pruneSharedRuntimeLock(lock, catalogue, compare);
      expect(lock).toEqual(before);
    });

  it("defers a complete duplicate subtree when its selected canonical record is incomplete", () => {
    const lock = fixture(), discarded = "node_modules/command/node_modules/" + io;
    delete lock.packages["node_modules/" + io].integrity;
    lock.packages[discarded] = record(io, "0.0.1");
    lock.packages[discarded + "/node_modules/" + contracts] = record(contracts, "0.0.99");
    pruneSharedRuntimeLock(lock, catalogue, compare);
    expect(lock.packages[discarded]).toEqual(record(io, "0.0.1"));
    expect(lock.packages[discarded + "/node_modules/" + contracts]).toEqual(record(contracts, "0.0.99"));
  });

  it.each(["0.0.2", "0.0.4"])("validates a duplicate %s beneath a retained canonical parent", version => {
    const lock = fixture(), child = "node_modules/" + io + "/node_modules/" + contracts;
    lock.packages[child] = record(contracts, version);
    const before = structuredClone(lock);
    if (version === "0.0.4") {
      expect(() => pruneSharedRuntimeLock(lock, catalogue, compare)).toThrow("newer");
      expect(lock).toEqual(before);
    } else {
      pruneSharedRuntimeLock(lock, catalogue, compare);
      expect(lock.packages[child]).toBeUndefined();
      expect(lock.packages["node_modules/" + io]).toEqual(before.packages["node_modules/" + io]);
    }
  });

  it.each(["registry", "local artifact", "local artifact with registry metadata"])("preserves canonical records, promotion trees and %s filesystem identities", source => {
    const lock = fixture(), selected = structuredClone(catalogue);
    const local = "packages/safe-bash/" + canonical;
    lock.packages[local] = record(contracts, "0.0.3");
    lock.packages[local + "/node_modules/" + io] = record(io, "0.0.1");
    selected.set("fs", { directory: "safe-fs", manifest: { name: "@poe-code/safe-fs" } });
    Object.assign(selected.get("safe-bash")!.manifest, { dependencies: {
      "@poe-platform/safe-fs": "https://registry.npmjs.org/@poe-platform/safe-fs/-/safe-fs-1.0.1.tgz",
      "@poe-code/safe-fs": "npm:@poe-platform/safe-fs@1.0.1"
    } });
    const filesystem = { version: "1.0.1", resolved: "https://registry.npmjs.org/@poe-platform/safe-fs/-/safe-fs-1.0.1.tgz", integrity: "sha512-filesystem" };
    lock.packages["node_modules/@poe-platform/safe-fs"] = filesystem;
    lock.packages["node_modules/@poe-code/safe-fs"] = { ...filesystem, name: "@poe-platform/safe-fs" };
    lock.packages["node_modules/@poe-platform/safe-fs/node_modules/" + contracts] = record(contracts, "0.0.2");
    if (source !== "registry") {
      selected.get("safe-bash")!.manifest.dependencies = {
        "@poe-platform/safe-fs": "file:out/safe-fs.tgz", "@poe-code/safe-fs": "file:out/safe-fs.tgz"
      };
      if (source === "local artifact") {
        lock.packages["node_modules/@poe-platform/safe-fs"].resolved = "file:out/safe-fs.tgz";
        lock.packages["node_modules/@poe-code/safe-fs"].resolved = "file:out/safe-fs.tgz";
      }
    }
    const before = structuredClone(lock);
    pruneSharedRuntimeLock(lock, selected, compare);
    for (const location of [local, local + "/node_modules/" + io,
      "node_modules/@poe-platform/safe-fs", "node_modules/@poe-code/safe-fs",
      "node_modules/@poe-platform/safe-fs/node_modules/" + contracts]) {
      expect(lock.packages[location]).toEqual(before.packages[location]);
    }
  });

  it("produces the same normalized files and lock with a promotion source", async () => {
    const lock = fixture(), local = "packages/safe-bash/" + canonical;
    lock.packages[local] = record(contracts, "0.0.3");
    lock.packages[local + "/node_modules/" + io] = record(io, "0.0.1");
    const normalize = async (input: typeof lock) => {
      vol.reset();
      vol.fromJSON({ "package.json": JSON.stringify({ workspaces: ["packages/safe-bash"] }),
        "package-lock.json": JSON.stringify(input),
        ...Object.fromEntries(Object.entries(input.packages).filter(([location]) => location.includes("node_modules/"))
          .flatMap(([location, entry]) => [[location + "/package.json", JSON.stringify(entry)], [location + "/dist/index.js", location]]))
      }, process.cwd());
      await normalizeSharedRuntimes("safe-bash", catalogue);
      return Object.fromEntries(Object.entries(vol.toJSON()).filter(([, contents]) => contents !== null));
    };
    const baseline = await normalize(structuredClone(lock));
    pruneSharedRuntimeLock(lock, catalogue, compare);
    expect(await normalize(lock)).toEqual(baseline);
  });
});

describe("isolated Safe Bash shared runtime", () => {
  const selected = new Map([
    ["@poe-platform/safe-bash", { directory: "safe-bash", manifest: {
      name: "@poe-platform/safe-bash",
      devDependencies: { "safe-bash-contracts": "npm:@poe-platform/safe-bash-contracts@0.0.3" }
    } }],
    ["safe-bash-contracts", { directory: "safe-bash-contracts", manifest: {
      name: "safe-bash-contracts", poeCode: { bundle: { sharedRuntime: true } }
    } }]
  ]);
  const canonical = "node_modules/safe-bash-contracts";
  const nested = "node_modules/command/node_modules/safe-bash-contracts";
  const workspaceNested = "packages/safe-bash/node_modules/command/node_modules/safe-bash-contracts";
  beforeEach(() => {
    vol.reset();
    vol.fromJSON({
      "package.json": JSON.stringify({ workspaces: ["packages/safe-bash"] }),
      [canonical + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash-contracts", version: "0.0.3" }),
      [canonical + "/dist/command.js"]: "canonical runtime",
      [nested + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash-contracts", version: "0.0.2" }),
      [nested + "/dist/command.js"]: "nested runtime",
      [workspaceNested + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash-contracts", version: "0.0.2" }),
      "node_modules/command/node_modules/ordinary/package.json": JSON.stringify({ name: "ordinary", version: "0.0.2" }),
      "packages/safe-bash-contracts/src/command.ts": "source runtime"
    }, process.cwd());
  });

  it("retains the selected published runtime and removes only installed nested copies", async () => {
    const bundled = "node_modules/command/dist/node_modules/safe-bash-contracts/package.json";
    const fixture = "node_modules/command/tests/fixture/node_modules/safe-bash-contracts/package.json";
    const manifest = JSON.stringify({ name: "@poe-platform/safe-bash-contracts", version: "0.0.2" });
    vol.fromJSON({ [bundled]: manifest, [fixture]: manifest }, process.cwd());
    await normalizeSharedRuntimes("safe-bash", selected);
    expect(memoryFs.existsSync(bundled)).toBe(false);
    expect(memoryFs.readFileSync(fixture, "utf8")).toBe(manifest);
    expect(memoryFs.existsSync(nested)).toBe(false);
    expect(memoryFs.existsSync(workspaceNested)).toBe(false);
    expect(memoryFs.readFileSync(canonical + "/dist/command.js", "utf8")).toBe("canonical runtime");
    expect(memoryFs.existsSync("node_modules/command/node_modules/ordinary/package.json")).toBe(true);
    expect(memoryFs.readFileSync("packages/safe-bash-contracts/src/command.ts", "utf8")).toBe("source runtime");
  });

  it("does not inspect newer runtimes inside a discarded package", async () => {
    const selectedRuntimes = new Map<string, { directory: string; manifest: Record<string, unknown> }>(selected);
    selectedRuntimes.set("safe-bash-io-engine", { directory: "safe-bash-io-engine", manifest: { name: "safe-bash-io-engine" } });
    selectedRuntimes.set("@poe-platform/safe-bash", { directory: "safe-bash", manifest: {
      name: "@poe-platform/safe-bash", devDependencies: {
        "safe-bash-contracts": "npm:@poe-platform/safe-bash-contracts@0.0.3",
        "safe-bash-io-engine": "npm:@poe-platform/safe-bash-io-engine@0.0.2"
      }
    } });
    const retained = "node_modules/safe-bash-io-engine";
    const discarded = "node_modules/command/node_modules/safe-bash-io-engine";
    const hidden = process.cwd() + "/" + discarded + "/dist/node_modules/safe-bash-contracts/package.json";
    const selectedManifest = JSON.stringify({ name: "@poe-platform/safe-bash-io-engine", version: "0.0.2" });
    vol.fromJSON({
      [retained + "/package.json"]: selectedManifest,
      [discarded + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash-io-engine", version: "0.0.1" }),
      [hidden]: JSON.stringify({ name: "@poe-platform/safe-bash-contracts", version: "0.0.99" })
    }, process.cwd());
    const read = vi.spyOn(fs, "readFileSync");
    try {
      await normalizeSharedRuntimes("safe-bash", selectedRuntimes);
      expect(read).not.toHaveBeenCalledWith(hidden, "utf8");
    } finally { read.mockRestore(); }
    expect(memoryFs.existsSync(discarded)).toBe(false);
    expect(memoryFs.readFileSync(retained + "/package.json", "utf8")).toBe(selectedManifest);
    expect(memoryFs.readFileSync(canonical + "/dist/command.js", "utf8")).toBe("canonical runtime");
  });

  it("waits for issued removals before rejecting and leaves later mutations untouched", async () => {
    const filesystemPackages = new Map<string, { directory: string; manifest: Record<string, unknown> }>(selected);
    filesystemPackages.set("@poe-code/safe-fs", { directory: "safe-fs", manifest: { name: "@poe-code/safe-fs" } });
    filesystemPackages.set("@poe-platform/safe-bash", { directory: "safe-bash", manifest: {
      name: "@poe-platform/safe-bash", dependencies: { "@poe-platform/safe-fs": "1.0.1" },
      devDependencies: { "safe-bash-contracts": "npm:@poe-platform/safe-bash-contracts@0.0.3",
        "@poe-code/safe-fs": "npm:@poe-platform/safe-fs@1.0.1" }
    } });
    const local = "packages/safe-bash/node_modules/safe-bash-contracts";
    const runtime = JSON.stringify({ name: "@poe-platform/safe-bash-contracts", version: "0.0.3" });
    const filesystem = JSON.stringify({ name: "@poe-platform/safe-fs", version: "1.0.1" });
    const lock = JSON.stringify({ packages: { [local]: { version: "0.0.3", integrity: "sha512-selected" } } });
    vol.fromJSON({
      [local + "/package.json"]: runtime,
      "node_modules/second/node_modules/safe-bash-contracts/package.json": runtime,
      "node_modules/third/node_modules/safe-bash-contracts/package.json": runtime,
      "node_modules/@poe-platform/safe-fs/package.json": filesystem,
      "node_modules/@poe-code/safe-fs/package.json": filesystem,
      "package-lock.json": lock
    }, process.cwd());
    const failure = new Error("removal failed");
    let finishRemoval!: () => void;
    const delayed = new Promise<void>(resolve => { finishRemoval = resolve; });
    const remove = vi.spyOn(fs.promises, "rm")
      .mockRejectedValueOnce(failure)
      .mockImplementationOnce(() => delayed)
      .mockResolvedValue(undefined);
    const promote = vi.spyOn(fs, "renameSync");
    const link = vi.spyOn(fs, "symlinkSync");
    const write = vi.spyOn(fs, "writeFileSync");
    let completed = false;
    const pending = normalizeSharedRuntimes("safe-bash", filesystemPackages).then(
      () => { completed = true; return undefined; },
      error => { completed = true; return error; }
    );
    try {
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(remove).toHaveBeenCalledTimes(4);
      expect(completed).toBe(false);
      finishRemoval();
      expect(await pending).toBe(failure);
      expect(remove).toHaveBeenCalledTimes(4);
      expect(promote).not.toHaveBeenCalled();
      expect(link).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();
      expect(memoryFs.existsSync(local + "/package.json")).toBe(true);
      expect(memoryFs.lstatSync("node_modules/@poe-code/safe-fs").isSymbolicLink()).toBe(false);
      expect(memoryFs.readFileSync("package-lock.json", "utf8")).toBe(lock);
    } finally {
      finishRemoval();
      await pending;
      remove.mockRestore();
      promote.mockRestore();
      link.mockRestore();
      write.mockRestore();
    }
  });

  it.each(["safe-bash-command-dd", "safe-bash-command-ffmpeg-wasm", "safe-bash-command-ffmpeg", "safe-bash-command-soffice", "safe-bash-command-gzip", "safe-bash-command-diff", "safe-bash-command-cp", "safe-bash-command-csvcut", "safe-bash-compression-engine", "safe-bash-command-zgrep", "safe-bash-command-zegrep", "safe-bash-command-zdiff", "safe-bash-command-zcmp", "safe-bash-command-xq", "safe-bash-command-xan", "safe-bash-command-which", "safe-bash-command-touch", "safe-bash-io-engine", "safe-bash-command-tar", "safe-bash-command-find", "safe-bash-command-ls", "safe-bash-command-du", "safe-bash-command-tree", "safe-bash-command-truncate", "safe-bash-command-python", "safe-bash-command-llm", "safe-bash-command-sed", "safe-bash-command-awk", "safe-bash-command-grep", "safe-bash-command-nl", "safe-bash-command-rg", "safe-bash-command-pdfinfo", "safe-bash-command-sort", "safe-bash-command-tac", "safe-bash-command-comm", "safe-bash-table-text-engine", "safe-bash-command-join", "safe-bash-command-paste", "safe-bash-command-column"])("gives %s and its dependencies one selected filesystem and Contracts runtime", async directory => {
    const selectedPackage = new Map<string, { directory: string; manifest: Record<string, unknown> }>(selected);
    selectedPackage.set(directory, { directory, manifest: {
      name: directory, devDependencies: {
        "safe-bash-contracts": "npm:@poe-platform/safe-bash-contracts@0.0.3",
        "@poe-code/safe-fs": "npm:@poe-platform/safe-fs@1.0.7"
      }
    } });
    selectedPackage.set("@poe-code/safe-fs", { directory: "safe-fs", manifest: { name: "@poe-code/safe-fs" } });
    const filesystem = "node_modules/@poe-code/safe-fs";
    const child = "node_modules/command/node_modules/@poe-code/safe-fs";
    vol.fromJSON({
      "package.json": JSON.stringify({ workspaces: ["packages/" + directory] }),
      [filesystem + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-fs", version: "1.0.7" }),
      [filesystem + "/dist/core.js"]: "selected published filesystem",
      [child + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-fs", version: "1.0.0" })
    }, process.cwd());
    await normalizeSharedRuntimes(directory, selectedPackage);
    expect(memoryFs.existsSync(child)).toBe(false);
    expect(memoryFs.existsSync(nested)).toBe(false);
    expect(memoryFs.readFileSync(filesystem + "/dist/core.js", "utf8")).toBe("selected published filesystem");
    expect(memoryFs.existsSync("node_modules/command/node_modules/ordinary/package.json")).toBe(true);
  });

  it("keeps registry integrity at the actual promoted filesystem location", async () => {
    const filesystemPackages = new Map<string, { directory: string; manifest: Record<string, unknown> }>(selected);
    filesystemPackages.set("@poe-code/safe-fs", { directory: "safe-fs", manifest: { name: "@poe-code/safe-fs" } });
    filesystemPackages.set("@poe-platform/safe-bash", { directory: "safe-bash", manifest: {
      name: "@poe-platform/safe-bash", dependencies: { "@poe-platform/safe-fs": "1.0.1" },
      devDependencies: { "@poe-code/safe-fs": "npm:@poe-platform/safe-fs@1.0.1" }
    } });
    const source = "packages/safe-bash/node_modules/@poe-platform/safe-fs";
    const target = "node_modules/@poe-platform/safe-fs";
    const alias = "node_modules/@poe-code/safe-fs";
    const installed = JSON.stringify({ name: "@poe-platform/safe-fs", version: "1.0.1" });
    const record = { version: "1.0.1", integrity: "sha512-filesystem" };
    const child = { version: "0.0.1", integrity: "sha512-xml" };
    const unrelated = { version: "2.0.0", integrity: "sha512-unrelated" };
    vol.fromJSON({
      [source + "/package.json"]: installed,
      [source + "/node_modules/xml/package.json"]: JSON.stringify({ name: "xml", version: "0.0.1" }),
      [alias + "/package.json"]: installed,
      "package-lock.json": JSON.stringify({ lockfileVersion: 3, packages: {
        [source]: record, [source + "/node_modules/xml"]: child,
        [alias]: record, "node_modules/unrelated": unrelated
      } })
    }, process.cwd());
    await normalizeSharedRuntimes("safe-bash", filesystemPackages);
    const lock = JSON.parse(memoryFs.readFileSync("package-lock.json", "utf8") as string);
    expect(lock.packages[target]).toEqual(record);
    expect(lock.packages[target + "/node_modules/xml"]).toEqual(child);
    expect(lock.packages[alias]).toEqual({ resolved: target, link: true });
    expect(lock.packages[source]).toBeUndefined();
    expect(lock.packages[source + "/node_modules/xml"]).toBeUndefined();
    expect(lock.packages["node_modules/unrelated"]).toEqual(unrelated);
    await normalizeSharedRuntimes("safe-bash", filesystemPackages);
    expect(JSON.parse(memoryFs.readFileSync("package-lock.json", "utf8") as string)).toEqual(lock);
  });

  it("refuses a canonical runtime that does not match the selected published pin", async () => {
    memoryFs.writeFileSync(canonical + "/package.json", JSON.stringify({ name: "@poe-platform/safe-bash-contracts", version: "0.0.2" }));
    await expect(normalizeSharedRuntimes("safe-bash", selected)).rejects.toThrow("published pin");
    expect(memoryFs.existsSync(nested)).toBe(true);
  });

  it("refuses to replace a newer nested runtime and leaves every installed copy intact", async () => {
    memoryFs.writeFileSync(workspaceNested + "/package.json", JSON.stringify({ name: "@poe-platform/safe-bash-contracts", version: "0.0.4" }));
    await expect(normalizeSharedRuntimes("safe-bash", selected)).rejects.toThrow("newer than");
    expect(memoryFs.existsSync(nested)).toBe(true);
    expect(memoryFs.existsSync(workspaceNested)).toBe(true);
    expect(memoryFs.readFileSync(canonical + "/dist/command.js", "utf8")).toBe("canonical runtime");
  });

  it("refuses a shared repository installation before changing dependencies", async () => {
    memoryFs.writeFileSync("package.json", JSON.stringify({ workspaces: ["packages/*"] }));
    await expect(normalizeSharedRuntimes("safe-bash", selected)).rejects.toThrow("isolated Safe Bash");
    expect(memoryFs.existsSync(nested)).toBe(true);
  });

  it("leaves other package installations untouched", async () => {
    await normalizeSharedRuntimes("unrelated-package", selected);
    expect(memoryFs.existsSync(nested)).toBe(true);
  });

  it("refuses a node_modules link to another checkout", async () => {
    memoryFs.renameSync("node_modules", "shared-node-modules");
    memoryFs.symlinkSync("shared-node-modules", "node_modules");
    await expect(normalizeSharedRuntimes("safe-bash", selected)).rejects.toThrow("local node_modules");
    expect(memoryFs.existsSync(nested)).toBe(true);
  });

  it("does not follow installed directory links into another checkout", async () => {
    vol.fromJSON({
      "outside/node_modules/safe-bash-contracts/package.json": JSON.stringify({ name: "@poe-platform/safe-bash-contracts", version: "0.0.2" })
    }, process.cwd());
    memoryFs.symlinkSync("../outside", "node_modules/foreign");
    memoryFs.symlinkSync("../../outside", "node_modules/command/dist");
    const readdir = fs.readdirSync;
    const nativeLink = memoryFs.readdirSync("outside/node_modules/safe-bash-contracts", { withFileTypes: true })[0]!;
    Object.defineProperty(nativeLink, "parentPath", { value: "node_modules/foreign/node_modules/safe-bash-contracts" });
    // Native recursive readdir follows this directory link; memfs does not.
    const recursive = vi.spyOn(fs, "readdirSync").mockImplementation(((directory, options) => {
      const entries = readdir(directory, options);
      return directory === "node_modules" && options?.recursive ? [...entries, nativeLink] : entries;
    }) as typeof fs.readdirSync);
    try { await normalizeSharedRuntimes("safe-bash", selected); }
    finally { recursive.mockRestore(); }
    expect(memoryFs.existsSync("outside/node_modules/safe-bash-contracts/package.json")).toBe(true);
    expect(memoryFs.existsSync(nested)).toBe(false);
  });

  it("normalizes explicitly pinned ordinary internal packages without changing third-party versions", async () => {
    const ordinary = new Map<string, { directory: string; manifest: Record<string, unknown> }>(selected);
    ordinary.set("safe-bash-contracts", { directory: "safe-bash-contracts", manifest: { name: "safe-bash-contracts" } });
    ordinary.set("@poe-platform/safe-bash", { directory: "safe-bash", manifest: {
      name: "@poe-platform/safe-bash", devDependencies: {
        "safe-bash-contracts": "npm:@poe-platform/safe-bash-contracts@0.0.3", "third-party": "0.0.3"
      }
    } });
    vol.fromJSON({
      "node_modules/third-party/package.json": JSON.stringify({ name: "third-party", version: "0.0.3" }),
      "node_modules/command/node_modules/third-party/package.json": JSON.stringify({ name: "third-party", version: "0.0.2" })
    }, process.cwd());
    await normalizeSharedRuntimes("safe-bash", ordinary);
    expect(memoryFs.existsSync(nested)).toBe(false);
    expect(memoryFs.existsSync("node_modules/command/node_modules/third-party/package.json")).toBe(true);
  });

  it("promotes main's exact selected version when npm hoists an older internal dependency", async () => {
    const ordinary = new Map<string, { directory: string; manifest: Record<string, unknown> }>(selected);
    ordinary.set("safe-bash-contracts", { directory: "safe-bash-contracts", manifest: { name: "safe-bash-contracts" } });
    memoryFs.writeFileSync(canonical + "/package.json", JSON.stringify({ name: "@poe-platform/safe-bash-contracts", version: "0.0.2" }));
    const local = "packages/safe-bash/node_modules/safe-bash-contracts";
    vol.fromJSON({
      [local + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash-contracts", version: "0.0.3" }),
      [local + "/dist/command.js"]: "selected local runtime"
    }, process.cwd());
    await normalizeSharedRuntimes("safe-bash", ordinary);
    expect(memoryFs.readFileSync(canonical + "/dist/command.js", "utf8")).toBe("selected local runtime");
    expect(memoryFs.existsSync(local)).toBe(false);
    expect(memoryFs.existsSync(nested)).toBe(false);
    expect(memoryFs.existsSync(workspaceNested)).toBe(false);
  });

  it("preserves an internal package that main does not explicitly pin", async () => {
    const unselected = new Map<string, { directory: string; manifest: Record<string, unknown> }>(selected);
    unselected.set("@poe-platform/safe-bash", { directory: "safe-bash", manifest: { name: "@poe-platform/safe-bash" } });
    await normalizeSharedRuntimes("safe-bash", unselected);
    expect(memoryFs.existsSync(nested)).toBe(true);
  });

  it.each(["outside", "packages/safe-fs", "missing"])("rejects a hoisted filesystem link to %s before changing installed packages", async target => {
    const filesystemPackages = new Map<string, { directory: string; manifest: Record<string, unknown> }>(selected);
    filesystemPackages.set("@poe-code/safe-fs", { directory: "safe-fs", manifest: { name: "@poe-code/safe-fs" } });
    filesystemPackages.set("@poe-platform/safe-bash", { directory: "safe-bash", manifest: {
      name: "@poe-platform/safe-bash", dependencies: { "@poe-platform/safe-fs": "1.0.1" },
      devDependencies: { "safe-bash-contracts": "npm:@poe-platform/safe-bash-contracts@0.0.3", "@poe-code/safe-fs": "npm:@poe-platform/safe-fs@1.0.1" }
    } });
    const installed = JSON.stringify({ name: "@poe-platform/safe-fs", version: "1.0.1" });
    vol.fromJSON({
      "node_modules/@poe-platform/safe-fs/package.json": installed,
      "packages/safe-bash/node_modules/@poe-code/safe-fs/package.json": installed,
      ...(target === "missing" ? {} : { [target + "/package.json"]: installed, [target + "/owner.txt"]: "outside owner" })
    }, process.cwd());
    memoryFs.mkdirSync("node_modules/@poe-code", { recursive: true });
    const link = "../../" + target;
    memoryFs.symlinkSync(link, "node_modules/@poe-code/safe-fs");
    await expect(normalizeSharedRuntimes("safe-bash", filesystemPackages)).rejects.toThrow("Unapproved hoisted runtime link");
    expect(memoryFs.readlinkSync("node_modules/@poe-code/safe-fs")).toBe(link);
    expect(memoryFs.existsSync(nested)).toBe(true);
    expect(memoryFs.existsSync("packages/safe-bash/node_modules/@poe-code/safe-fs/package.json")).toBe(true);
    if (target !== "missing") expect(memoryFs.readFileSync(target + "/owner.txt", "utf8")).toBe("outside owner");
  });

  it.each(["matching", "older hoisted", "newer nested", "inconsistent aliases"])("validates canonical public SafeFS ownership: %s", async kind => {
    const filesystemPackages = new Map<string, { directory: string; manifest: Record<string, unknown> }>(selected);
    filesystemPackages.set("@poe-code/safe-fs", { directory: "safe-fs", manifest: { name: "@poe-code/safe-fs" } });
    filesystemPackages.set("@poe-platform/safe-bash", { directory: "safe-bash", manifest: {
      name: "@poe-platform/safe-bash", dependencies: { "@poe-platform/safe-fs": "1.0.1" },
      devDependencies: { "safe-bash-contracts": "npm:@poe-platform/safe-bash-contracts@0.0.3",
        "@poe-code/safe-fs": "npm:@poe-platform/safe-fs@" + (kind === "inconsistent aliases" ? "1.0.0" : "1.0.1") }
    } });
    for (const name of ["@poe-code/safe-fs", "@poe-platform/safe-fs"]) {
      vol.fromJSON({
        ["node_modules/" + name + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-fs",
          version: ["inconsistent aliases", "older hoisted"].includes(kind) && name === "@poe-code/safe-fs" ? "1.0.0" : "1.0.1" }),
        ["node_modules/command/node_modules/" + name + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-fs", version: kind === "newer nested" ? "1.0.2" : "1.0.0" })
      }, process.cwd());
    }
    if (kind === "older hoisted") {
      vol.fromJSON({
        "packages/safe-bash/node_modules/@poe-code/safe-fs/package.json": JSON.stringify({ name: "@poe-platform/safe-fs", version: "1.0.1" })
      }, process.cwd());
      memoryFs.mkdirSync("packages/safe-bash/node_modules/@poe-platform", { recursive: true });
      memoryFs.renameSync("node_modules/@poe-platform/safe-fs", "packages/safe-bash/node_modules/@poe-platform/safe-fs");
    }
    const accepted = kind === "matching" || kind === "older hoisted";
    if (accepted) await normalizeSharedRuntimes("safe-bash", filesystemPackages);
    else await expect(normalizeSharedRuntimes("safe-bash", filesystemPackages))
      .rejects.toThrow(kind === "newer nested" ? "newer than" : "same published version");
    for (const name of ["@poe-code/safe-fs", "@poe-platform/safe-fs"]) {
      expect(memoryFs.existsSync("node_modules/" + name + "/package.json")).toBe(true);
      expect(memoryFs.existsSync("node_modules/command/node_modules/" + name)).toBe(!accepted);
    }
    if (accepted) {
      expect(memoryFs.existsSync("packages/safe-bash/node_modules/@poe-code/safe-fs")).toBe(false);
      expect(memoryFs.realpathSync("node_modules/@poe-code/safe-fs"))
        .toBe(memoryFs.realpathSync("node_modules/@poe-platform/safe-fs"));
      await normalizeSharedRuntimes("safe-bash", filesystemPackages);
    }
  });
});

describe("Safe Bash bundled dependency materialization", () => {
  const selected = "packages/safe-bash";
  const tree = () => [
    { location: selected, dependencies: { ordinary: "2.0.0", "@scope/tool": "1.0.0", "@poe-platform/safe-fs": "1.0.0" },
      devDependencies: { turbo: "1.0.0" }, to: [selected + "/node_modules/ordinary", "node_modules/@scope/tool", "node_modules/@poe-platform/safe-fs", "node_modules/turbo"] },
    { location: selected + "/node_modules/ordinary", name: "ordinary", version: "2.0.0", to: [] },
    { location: "node_modules/@scope/tool", name: "published-tool", version: "1.0.0", dependencies: { engine: "1.0.0" },
      optionalDependencies: { absent: "1.0.0" }, peerDependencies: { workerd: "1.0.0" }, to: ["node_modules/@scope/tool/node_modules/engine", "node_modules/workerd"] },
    { location: "node_modules/@scope/tool/node_modules/engine", name: "engine", version: "1.0.0", dependencies: { "@scope/tool": "1.0.0" }, to: ["node_modules/@scope/tool"] },
    { location: "node_modules/turbo", name: "turbo", version: "1.0.0", to: [] },
    { location: "node_modules/workerd", name: "workerd", version: "1.0.0", to: [] },
    { location: "node_modules/ordinary", name: "ordinary", version: "1.0.0", to: [] },
    { location: "node_modules/@poe-platform/safe-fs", name: "@poe-platform/safe-fs", version: "1.0.0", to: [] }
  ].map(node => ({ ...node, path: process.cwd() + "/" + node.location }));

  beforeEach(() => {
    vi.mocked(fs.cpSync).mockClear();
    vi.mocked(execFileSync).mockReturnValue(JSON.stringify(tree()));
    vol.reset();
    vol.fromJSON({
      "package.json": JSON.stringify({ workspaces: [selected] }),
      "node_modules/ordinary/package.json": JSON.stringify({ name: "ordinary", version: "1.0.0" }),
      "node_modules/ordinary/old-only.js": "old version file",
      "node_modules/@scope/tool/package.json": JSON.stringify({ name: "published-tool", version: "1.0.0" }),
      "node_modules/@scope/tool/node_modules/engine/package.json": JSON.stringify({ name: "engine", version: "1.0.0" }),
      "node_modules/@scope/tool/node_modules/unrelated/package.json": "{}",
      "node_modules/.package-lock.json": "root metadata",
      "node_modules/.bin/tool": "root executable",
      [selected + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash" }),
      [selected + "/node_modules/ordinary/package.json"]: JSON.stringify({ name: "ordinary", version: "2.0.0" })
    }, process.cwd());
    memoryFs.mkdirSync("node_modules/@poe-platform", { recursive: true });
    memoryFs.symlinkSync("../../" + selected, "node_modules/@poe-platform/safe-bash");
  });

  it("copies only npm's bundled runtime closure with original nested versions and aliases", () => {
    const bundled = materializeBundledDependencies("safe-bash");
    expect(bundled).toEqual(new Set([
      selected + "/node_modules/ordinary", selected + "/node_modules/@scope/tool", selected + "/node_modules/@scope/tool/node_modules/engine"
    ]));
    expect(fs.cpSync).toHaveBeenCalledTimes(2);
    const copies = vi.mocked(fs.cpSync).mock.calls;
    expect(copies.map(([source, destination]) => [source, destination])).toEqual([
      [process.cwd() + "/node_modules/@scope/tool", "packages/safe-bash/node_modules/@scope/tool"],
      [process.cwd() + "/node_modules/@scope/tool/node_modules/engine", "packages/safe-bash/node_modules/@scope/tool/node_modules/engine"]
    ]);
    const options = copies[0][2]!;
    expect(options.recursive).toBe(true);
    expect(options.filter!(process.cwd() + "/node_modules/@scope/tool/node_modules", "unused")).toBe(false);
    expect(options.filter!(process.cwd() + "/node_modules/@scope/tool/index.js", "unused")).toBe(true);
    expect(memoryFs.readFileSync(selected + "/node_modules/ordinary/package.json", "utf8"))
      .toBe(JSON.stringify({ name: "ordinary", version: "2.0.0" }));
    expect(memoryFs.existsSync(selected + "/node_modules/ordinary/old-only.js")).toBe(false);
    expect(memoryFs.existsSync(selected + "/node_modules/@poe-platform/safe-bash")).toBe(false);
    expect(memoryFs.existsSync(selected + "/node_modules/.package-lock.json")).toBe(false);
    expect(memoryFs.existsSync(selected + "/node_modules/.bin")).toBe(false);
  });

  it("follows the existing selected-local version and its own native dependency graph", () => {
    const nodes = tree();
    nodes[2].dependencies = { ordinary: "1.0.0" };
    nodes[2].to = ["node_modules/ordinary"];
    nodes[1].dependencies = { child: "2.0.0" };
    nodes[1].to = ["node_modules/child"];
    nodes.push({ location: "node_modules/child", path: process.cwd() + "/node_modules/child", name: "child", version: "2.0.0", to: [] });
    vol.fromJSON({ "node_modules/child/package.json": JSON.stringify({ name: "child", version: "2.0.0" }) }, process.cwd());
    vi.mocked(execFileSync).mockReturnValue(JSON.stringify(nodes));
    const bundled = materializeBundledDependencies("safe-bash");
    expect(bundled).toEqual(new Set([selected + "/node_modules/@scope/tool", selected + "/node_modules/ordinary", selected + "/node_modules/child"]));
    expect(vi.mocked(fs.cpSync).mock.calls.map(([source]) => source)).toEqual([
      process.cwd() + "/node_modules/@scope/tool", process.cwd() + "/node_modules/child"
    ]);
    expect(JSON.parse(memoryFs.readFileSync(selected + "/node_modules/ordinary/package.json", "utf8") as string).version).toBe("2.0.0");
  });

  it("skips source-map files during copying while keeping runtime data and map-named directories", () => {
    const source = process.cwd() + "/node_modules/@scope/tool";
    const omitted = ["index.js.map", "index.mjs.map", "index.cjs.map", "index.d.ts.map", "index.d.mts.map", "index.d.cts.map"];
    vol.fromJSON(Object.fromEntries([
      ...omitted.map(filename => [source + "/" + filename, "source map"]),
      [source + "/data.js.map/runtime.js", "runtime"],
      [source + "/world.map", "runtime data"],
      [source + "/index.d.ts", "public declarations"],
      [source + "/test/runtime.js", "unrelated test-named runtime"]
    ]));
    memoryFs.symlinkSync("world.map", source + "/linked.js.map");
    materializeBundledDependencies("safe-bash");
    const filter = vi.mocked(fs.cpSync).mock.calls.find(([filename]) => filename === source)![2]!.filter!;
    for (const filename of omitted) expect(filter(source + "/" + filename, "unused")).toBe(false);
    for (const filename of ["data.js.map", "data.js.map/runtime.js", "world.map", "index.d.ts", "test/runtime.js", "linked.js.map"])
      expect(filter(source + "/" + filename, "unused")).toBe(true);
  });

  it("omits only the already-excluded development paths before copying", () => {
    const owners = ["safe-bash-command-ssconvert", "safe-bash-command-ruby", "@formatjs/intl-numberformat", "@poe-code/safe-js", "other"];
    const nodes = owners.map(name => ({ name, version: "1.0.0", location: "node_modules/" + name,
      path: process.cwd() + "/node_modules/" + name, to: [] }));
    vi.mocked(execFileSync).mockReturnValue(JSON.stringify([
      { location: selected, dependencies: Object.fromEntries(owners.map(name => [name, "1.0.0"])), to: nodes.map(node => node.location) },
      ...nodes
    ]));
    const omitted = ["safe-bash-command-ssconvert/dist/testing", "@formatjs/intl-numberformat/locale-data", "@poe-code/safe-js/dist/node_modules/@formatjs/intl-numberformat/locale-data", "other/dist/node_modules/entities/src", "other/dist/tsconfig.tsbuildinfo", "other/dist/types.compile-check.js"];
    const retained = ["safe-bash-command-ssconvert/dist/index.d.ts", "safe-bash-command-ruby/dist/runtime/usr/local/lib/ruby/test/unit.rb", "@formatjs/intl-numberformat/index.d.ts", "@poe-code/safe-js/dist/intl-data/dist/numberformat.js", "@poe-code/safe-js/dist/node_modules/@formatjs/intl-numberformat/LICENSE.md", "other/dist/testing"];
    vol.fromJSON(Object.fromEntries([
      ...nodes.map(node => [node.path + "/package.json", JSON.stringify({ name: node.name, version: node.version })]),
      ...[...omitted, ...retained].map(filename => [process.cwd() + "/node_modules/" + filename, "payload"])
    ]));
    materializeBundledDependencies("safe-bash");
    for (const filename of [...omitted, ...retained]) {
      const owner = owners.find(name => filename.startsWith(name + "/"))!;
      const source = process.cwd() + "/node_modules/" + owner;
      const filter = vi.mocked(fs.cpSync).mock.calls.find(([filename]) => filename === source)![2]!.filter!;
      expect(filter(process.cwd() + "/node_modules/" + filename, selected + "/node_modules/" + filename)).toBe(retained.includes(filename));
    }
  });

  it("rejects missing required runtime dependencies before copying", () => {
    const nodes = tree();
    nodes[2].to = [];
    vi.mocked(execFileSync).mockReturnValue(JSON.stringify(nodes));
    expect(() => materializeBundledDependencies("safe-bash")).toThrow("Missing bundled runtime dependency: engine");
    expect(fs.cpSync).not.toHaveBeenCalled();
  });

  it("leaves other package layouts untouched", () => {
    vi.mocked(execFileSync).mockClear();
    materializeBundledDependencies("safe-bash-command-cat");
    expect(fs.cpSync).not.toHaveBeenCalled();
    expect(execFileSync).not.toHaveBeenCalled();
    expect(memoryFs.existsSync(selected + "/node_modules/@scope/tool")).toBe(false);
  });
});

it.each(["alias", "tarball"])("records normalized %s pins in bundled manifests without changing runtime bytes", async kind => {
  vol.reset();
  const directory = "packages/safe-bash";
  const pin = (name: string, version: string) => `npm:@poe-platform/${name}@${version}`;
  const selected = { "safe-bash-contracts": pin("safe-bash-contracts", "0.0.3"),
    "safe-bash-byte-input-engine": pin("safe-bash-byte-input-engine", "0.0.3"),
    "safe-bash-checksum-engine": pin("safe-bash-checksum-engine", "0.0.3"),
    "safe-bash-io-engine": kind === "alias" ? pin("safe-bash-io-engine", "0.0.5")
      : "https://registry.npmjs.org/@poe-platform/safe-bash-io-engine/-/safe-bash-io-engine-0.0.5.tgz" };
  const child = { name: "@poe-platform/safe-bash-command-md5sum", version: "0.0.2",
    dependencies: { "safe-bash-contracts": pin("safe-bash-contracts", "0.0.2"),
      "safe-bash-byte-input-engine": pin("safe-bash-byte-input-engine", "0.0.2"),
      "safe-bash-checksum-engine": pin("safe-bash-checksum-engine", "0.0.2"), ordinary: "^1.0.0" },
    devDependencies: { "safe-bash-checksum-engine": pin("safe-bash-checksum-engine", "0.0.2") },
    optionalDependencies: { "safe-bash-io-engine": pin("safe-bash-io-engine", "0.0.2") },
    peerDependencies: { "safe-bash-contracts": pin("safe-bash-contracts", "0.0.2") } };
  const filename = directory + "/node_modules/safe-bash-command-md5sum/package.json";
  const runtime = "export { createHash } from 'safe-bash-checksum-engine';";
  vol.fromJSON({
    "package.json": JSON.stringify({ workspaces: [directory] }),
    "node_modules/@poe-platform/safe-fs/package.json": JSON.stringify({ name: "@poe-platform/safe-fs", version: "1.0.1" }),
    [directory + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash",
      dependencies: { "@poe-platform/safe-fs": "1.0.1", "safe-bash-contracts": selected["safe-bash-contracts"] },
      devDependencies: { "safe-bash-byte-input-engine": selected["safe-bash-byte-input-engine"],
        "safe-bash-checksum-engine": selected["safe-bash-checksum-engine"], "safe-bash-io-engine": selected["safe-bash-io-engine"],
        ordinary: "https://registry.npmjs.org/ordinary/-/ordinary-2.0.0.tgz" } }),
    [directory + "/dist/index.js"]: "export {};",
    [filename]: JSON.stringify(child),
    [directory + "/node_modules/safe-bash-command-md5sum/dist/index.js"]: runtime,
    "node_modules/safe-bash-command-md5sum/package.json": JSON.stringify(child)
  }, process.cwd());
  await canonicalizeBundledFilesystem("safe-bash", new Map([["@poe-code/safe-fs", { directory: "safe-fs", manifest: { name: "@poe-code/safe-fs" } }]]),
    new Set([directory + "/node_modules/safe-bash-command-md5sum"]));
  const normalized = JSON.parse(memoryFs.readFileSync(filename, "utf8") as string);
  expect(normalized.dependencies).toEqual({ ...child.dependencies,
    "safe-bash-contracts": selected["safe-bash-contracts"],
    "safe-bash-byte-input-engine": selected["safe-bash-byte-input-engine"],
    "safe-bash-checksum-engine": selected["safe-bash-checksum-engine"] });
  expect(normalized.devDependencies).toEqual({ "safe-bash-checksum-engine": selected["safe-bash-checksum-engine"] });
  expect(normalized.optionalDependencies).toEqual({ "safe-bash-io-engine": selected["safe-bash-io-engine"] });
  expect(normalized.peerDependencies).toEqual({ "safe-bash-contracts": selected["safe-bash-contracts"] });
  expect(memoryFs.readFileSync(directory + "/node_modules/safe-bash-command-md5sum/dist/index.js", "utf8")).toBe(runtime);
  expect(JSON.parse(memoryFs.readFileSync("node_modules/safe-bash-command-md5sum/package.json", "utf8") as string)).toEqual(child);
});

it("routes main and bundled filesystem imports through the external public owner", async () => {
  vol.reset();
  const directory = "packages/safe-bash";
  const canonical = "export { BytePath } from '@poe-platform/safe-fs';";
  vol.fromJSON({
    "package.json": JSON.stringify({ workspaces: ["packages/safe-bash"] }),
    "node_modules/@poe-platform/safe-fs/package.json": JSON.stringify({ name: "@poe-platform/safe-fs", version: "1.0.1" }),
    [directory + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash", bundleDependencies: true,
      dependencies: { "@poe-platform/safe-fs": "1.0.1", "@poe-code/safe-fs": "npm:@poe-platform/safe-fs@1.0.1", command: "0.0.1" } }),
    [directory + "/dist/index.js"]: "export { BytePath } from '@poe-code/safe-fs'; const unchanged = '@poe-code/safe-fs';",
    [directory + "/dist/canonical.js"]: canonical,
    [directory + "/node_modules/command/dist/index.js"]: "export { writeFuseFile } from '@poe-code/safe-fs/runtime-core';",
    [directory + "/node_modules/command/dist/index.d.ts"]: "export type { FuseFileSystem } from '@poe-code/safe-fs';",
    [directory + "/node_modules/old-bash/index.js"]: 'export * from "@poe-code/safe-fs";',
    [directory + "/node_modules/command/node_modules/peer/index.js"]: 'export * from "@poe-code/safe-fs";',
    [directory + "/node_modules/command/node_modules/nested/index.js"]: 'export * from "@poe-code/safe-fs";',
    [directory + "/node_modules/command/package.json"]: JSON.stringify({ name: "command", dependencies: { "@poe-code/safe-fs": "npm:@poe-platform/safe-fs@1.0.0", ordinary: "1.0.0" },
      devDependencies: { "@poe-code/safe-fs": "npm:@poe-platform/safe-fs@1.0.0" }, peerDependencies: { "@poe-platform/safe-fs": "1.0.0" } }),
    [directory + "/node_modules/@poe-code/safe-fs/package.json"]: "{}",
    [directory + "/node_modules/@poe-platform/safe-fs/package.json"]: "{}",
    "node_modules/command/dist/index.js": "original published dependency",
    "packages/safe-fs/src/index.ts": "original source"
  }, process.cwd());
  const rewrite = vi.spyOn(moduleSpecifiers, "rewriteModuleSpecifiers");
  await canonicalizeBundledFilesystem("safe-bash", new Map([["@poe-code/safe-fs", { directory: "safe-fs", manifest: { name: "@poe-code/safe-fs" } }]]),
    new Set([directory + "/node_modules/command", directory + "/node_modules/command/node_modules/nested"]));
  const parsed = rewrite.mock.calls.map(([filename]) => filename);
  rewrite.mockRestore();
  expect(parsed).not.toContain(directory + "/dist/canonical.js");
  expect(memoryFs.readFileSync(directory + "/dist/canonical.js", "utf8")).toBe(canonical);
  expect(memoryFs.readFileSync(directory + "/node_modules/old-bash/index.js", "utf8")).toBe('export * from "@poe-code/safe-fs";');
  expect(memoryFs.readFileSync(directory + "/node_modules/command/node_modules/peer/index.js", "utf8")).toBe('export * from "@poe-code/safe-fs";');
  expect(memoryFs.readFileSync(directory + "/node_modules/command/node_modules/nested/index.js", "utf8")).toBe('export * from "@poe-platform/safe-fs";');
  const main = JSON.parse(memoryFs.readFileSync(directory + "/package.json", "utf8") as string);
  expect(main.dependencies).toEqual({ "@poe-platform/safe-fs": "1.0.1", command: "0.0.1" });
  expect(main.bundleDependencies).toEqual(["command"]);
  expect(memoryFs.readFileSync(directory + "/dist/index.js", "utf8"))
    .toBe('export { BytePath } from "@poe-platform/safe-fs"; const unchanged = \'@poe-code/safe-fs\';');
  expect(memoryFs.readFileSync(directory + "/node_modules/command/dist/index.js", "utf8"))
    .toBe('export { writeFuseFile } from "@poe-platform/safe-fs/runtime-core";');
  expect(memoryFs.readFileSync(directory + "/node_modules/command/dist/index.d.ts", "utf8"))
    .toBe('export type { FuseFileSystem } from "@poe-platform/safe-fs";');
  const child = JSON.parse(memoryFs.readFileSync(directory + "/node_modules/command/package.json", "utf8") as string);
  expect(child.dependencies).toEqual({ ordinary: "1.0.0" });
  expect(child.devDependencies).toEqual({});
  expect(child.peerDependencies).toEqual({});
  expect(memoryFs.existsSync(directory + "/node_modules/@poe-code/safe-fs")).toBe(false);
  expect(memoryFs.existsSync(directory + "/node_modules/@poe-platform/safe-fs")).toBe(false);
  expect(memoryFs.readFileSync("node_modules/command/dist/index.js", "utf8")).toBe("original published dependency");
  expect(memoryFs.readFileSync("packages/safe-fs/src/index.ts", "utf8")).toBe("original source");
});

it.each(["safe-fs", "safe-js"])("materializes the npm %s package from installed dependencies", directory => {
  vol.reset();
  vi.mocked(fs.cpSync).mockClear();
  vol.fromJSON({
    "package.json": JSON.stringify({ workspaces: ["packages/" + directory] }),
    "node_modules/@poe-code/xml-ast/package.json": JSON.stringify({ name: "@poe-platform/xml-ast", version: "0.0.1" }),
    ["packages/" + directory + "/package.json"]: JSON.stringify({ name: "@poe-platform/" + directory })
  }, process.cwd());
  vi.mocked(execFileSync).mockReturnValue(JSON.stringify([
    { location: "packages/" + directory, dependencies: { "@poe-code/xml-ast": "npm:@poe-platform/xml-ast@0.0.1" }, to: ["node_modules/@poe-code/xml-ast"] },
    { location: "node_modules/@poe-code/xml-ast", path: process.cwd() + "/node_modules/@poe-code/xml-ast", name: "@poe-platform/xml-ast", version: "0.0.1", to: [] }
  ]));
  materializeBundledDependencies(directory);
  if (directory === "safe-fs") expect(fs.cpSync).toHaveBeenCalledWith(process.cwd() + "/node_modules/@poe-code/xml-ast", "packages/" + directory + "/node_modules/@poe-code/xml-ast",
    { recursive: true, filter: expect.any(Function) });
  else expect(fs.cpSync).not.toHaveBeenCalled();
});

it.each(["safe-bash", "safe-js"])("keeps one public filesystem and XML identity in %s", directory => {
  vol.reset();
  const root = "packages/" + directory;
  const manifest = { name: "@poe-platform/" + directory, dependencies: {
    "@poe-platform/safe-fs": "1.0.6", "@poe-code/xml-ast": "npm:@poe-platform/xml-ast@0.0.1"
  } };
  vol.fromJSON({
    "package.json": JSON.stringify({ workspaces: [root] }),
    [root + "/package.json"]: JSON.stringify(manifest),
    "node_modules/@poe-platform/safe-fs/package.json": JSON.stringify({ version: "1.0.6" }),
    [root + "/dist/index.js"]: "export { XmlDocument } from '@poe-code/xml-ast';",
    [root + "/node_modules/@poe-code/xml-ast/package.json"]: JSON.stringify({ name: "@poe-platform/xml-ast" })
  }, process.cwd());
  return canonicalizeBundledFilesystem(directory, new Map([["@poe-code/safe-fs", { directory: "safe-fs", manifest: { name: "@poe-code/safe-fs" } }]]), new Set())
    .then(() => {
      expect(memoryFs.readFileSync(root + "/dist/index.js", "utf8")).toBe('export { XmlDocument } from "@poe-platform/safe-fs/xml";');
      expect(memoryFs.existsSync(root + "/node_modules/@poe-code/xml-ast")).toBe(false);
      expect(JSON.parse(memoryFs.readFileSync(root + "/package.json", "utf8") as string).dependencies).toEqual({ "@poe-platform/safe-fs": "1.0.6" });
    });
});

it("preserves the public host peer range while pinning its development install", () => {
  const dependency = { directory: "safe-bash", manifest: { name: "@poe-platform/safe-bash", version: "1.0.6" } };
  const pkg = { directory: "host-extension", manifest: { name: "host-extension",
    peerDependencies: { "@poe-platform/safe-bash": "^1.0.6" },
    devDependencies: { "@poe-platform/safe-bash": "1.0.6" } } };
  const result = publicationManifest(pkg, new Map([[dependency.manifest.name, dependency]]), ["@poe-platform/safe-bash/playwright"]);
  expect(result.peerDependencies).toEqual({ "@poe-platform/safe-bash": "^1.0.6" });
  expect(result.devDependencies).toEqual({ "@poe-platform/safe-bash": "npm:@poe-platform/safe-bash@1.0.6" });
  expect(result.dependencies).toEqual({});
});

it("preserves an explicit npm artifact pin in a mixed-registry installation", () => {
  const dependency = { directory: "safe-fs", manifest: { name: "@poe-code/safe-fs", version: "1.0.7" } };
  const url = "https://registry.npmjs.org/@poe-platform/safe-fs/-/safe-fs-1.0.7.tgz";
  const pkg = { directory: "consumer", manifest: { name: "consumer", dependencies: { "@poe-code/safe-fs": url } } };
  const result = publicationManifest(pkg, new Map([[dependency.manifest.name, dependency]]), ["@poe-code/safe-fs"]);
  expect(result.dependencies).toEqual({ "@poe-code/safe-fs": url });
});


it.each(["1.0.7", "1.0.8"])("validates installed version %s against an explicit npm runtime artifact", async version => {
  vol.reset();
  const url = "https://registry.npmjs.org/@poe-platform/safe-fs/-/safe-fs-1.0.7.tgz";
  const selected = new Map([
    ["@poe-platform/safe-js", { directory: "safe-js", manifest: {
      name: "@poe-platform/safe-js", dependencies: { "@poe-platform/safe-fs": url },
      devDependencies: { "@poe-code/safe-fs": url }
    } }],
    ["@poe-code/safe-fs", { directory: "safe-fs", manifest: { name: "@poe-code/safe-fs" } }]
  ]);
  vol.fromJSON({
    "package.json": JSON.stringify({workspaces:["packages/safe-js"]}),
    "node_modules/@poe-platform/safe-fs/package.json": JSON.stringify({name:"@poe-platform/safe-fs",version}),
    "node_modules/@poe-code/safe-fs/package.json": JSON.stringify({name:"@poe-platform/safe-fs",version})
  }, process.cwd());
  if (version === "1.0.7") {
    await normalizeSharedRuntimes("safe-js", selected);
    expect(memoryFs.realpathSync("node_modules/@poe-code/safe-fs")).toBe(memoryFs.realpathSync("node_modules/@poe-platform/safe-fs"));
  } else {
    await expect(normalizeSharedRuntimes("safe-js", selected)).rejects.toThrow("published pin");
    expect(memoryFs.lstatSync("node_modules/@poe-code/safe-fs").isSymbolicLink()).toBe(false);
  }
});

it("keeps an existing unscoped npm dependency under its published name", () => {
  const dependency = { directory: "toolcraft-schema", manifest: {name:"toolcraft-schema",version:"0.0.969"} };
  const selected = new Map([["toolcraft-schema",dependency],["consumer",{directory:"consumer",manifest:{name:"consumer",private:true,dependencies:{"toolcraft-schema":"0.0.969"}}}]]);
  const result=isolatedPackage(root, selected, "consumer", {tasks:{}});
  expect(result.manifest.dependencies["toolcraft-schema"]).toBe("0.0.969");
});
