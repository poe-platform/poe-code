import { describe, expect, it, vi } from "vitest";
import { fs, vol } from "memfs";
import { deduplicateBundledPackages } from "./dedupe-bundled-packages.mjs";

vi.mock("node:fs", async () => ({ default: (await import("memfs")).fs }));

const root = "/package/dist";
const outer = root + "/node_modules";
const nested = outer + "/bundle/dist/node_modules";

function install(parent: string, name: string, dependencies = {}, extra = {}) {
  vol.fromJSON({
    [parent + "/" + name + "/package.json"]: JSON.stringify({ name, version: "12.34.56", dependencies, ...extra }),
    [parent + "/" + name + "/index.js"]: "exports.value = 42;",
    [parent + "/" + name + "/index.d.ts"]: "export declare const value: number;",
    [parent + "/" + name + "/LICENSE"]: "license"
  });
}

describe("bundled package deduplication", () => {
  it("shares arbitrary versions and a cyclic dependency closure at any bundle depth", () => {
    vol.reset();
    for (const parent of [outer, nested, nested + "/another/dist/node_modules"]) {
      install(parent, "@scope/one", { two: "*" });
      install(parent, "two", { "@scope/one": "*", buffer: "*" });
      install(parent, "buffer");
    }
    deduplicateBundledPackages(root);
    expect(fs.existsSync(outer + "/@scope/one/index.js")).toBe(true);
    expect(fs.existsSync(outer + "/two/LICENSE")).toBe(true);
    expect(fs.existsSync(nested + "/@scope/one")).toBe(false);
    expect(fs.existsSync(nested + "/two")).toBe(false);
    expect(fs.existsSync(nested + "/another/dist/node_modules/two")).toBe(false);
    const once = vol.toJSON();
    deduplicateBundledPackages(root);
    expect(vol.toJSON()).toEqual(once);
  });

  it.each(["runtime", "version", "license", "executable", "symlink", "dependency", "peer", "optional", "missing"])("retains packages with different %s", difference => {
    vol.reset();
    for (const parent of [outer, nested]) {
      install(parent, "one", { two: "*" });
      install(parent, "two", difference === "missing" ? { absent: "*" } : {},
        difference === "peer" ? { peerDependencies: { peer: "*" } } :
          difference === "optional" ? { optionalDependencies: { peer: "*" } } : {});
    }
    const file = nested + "/two/index.js";
    if (difference === "runtime") fs.writeFileSync(file, "exports.value = 43;");
    if (difference === "version") fs.writeFileSync(nested + "/two/package.json", '{"name":"two","version":"12.34.57"}');
    if (difference === "license") fs.unlinkSync(outer + "/two/LICENSE");
    if (difference === "executable") fs.chmodSync(file, 0o755);
    if (difference === "symlink") { fs.unlinkSync(file); fs.symlinkSync(outer + "/two/index.js", file); }
    if (difference === "dependency") {
      install(outer + "/bundle/node_modules", "two");
      fs.writeFileSync(outer + "/bundle/node_modules/two/index.js", "exports.value = 43;");
    }
    if (["peer", "optional"].includes(difference)) install(nested, "peer");
    const before = vol.toJSON();
    deduplicateBundledPackages(root);
    expect(vol.toJSON()).toEqual(before);
  });

  it("retains a parent whose private dependency would resolve a different peer after moving", () => {
    vol.reset();
    for (const parent of [outer, nested]) {
      install(parent, "one", { child: "*" });
      install(parent + "/one/node_modules", "child", {}, { peerDependencies: { peer: "*" } });
    }
    install(nested, "peer");
    const before = vol.toJSON();
    deduplicateBundledPackages(root);
    expect(vol.toJSON()).toEqual(before);
  });

  it("allows absent optional peers and ignores packing-normalized write permissions", () => {
    vol.reset();
    for (const parent of [outer, nested]) install(parent, "one", {}, {
      optionalDependencies: { absent: "*" }, peerDependencies: { peer: "*" }, peerDependenciesMeta: { peer: { optional: true } }
    });
    fs.chmodSync(nested + "/one/index.js", 0o600);
    deduplicateBundledPackages(root);
    expect(fs.existsSync(nested + "/one")).toBe(false);
    expect(fs.existsSync(outer + "/one/index.d.ts")).toBe(true);
  });
});
