import { describe, expect, it, vi } from "vitest";
import { fs, vol } from "memfs";
import { finalizePublicPackage, publicBundledManifest, removeDevelopmentArtifacts } from "./finalize-public-package.mjs";

vi.mock("node:fs", async () => ({ default: (await import("memfs")).fs }));

describe("standalone public npm artifacts", () => {
  it("stages the npm runtime closure before packing without unrelated peers", () => {
    const root = "/package";
    const manifest = { dependencies: { command: "1.0.0", "@poe-platform/safe-fs": "1.0.24" }, bundleDependencies: ["command"] };
    vol.reset();
    vol.fromJSON({
      [root + "/package.json"]: JSON.stringify(manifest),
      [root + "/dist/index.js"]: 'export { value } from "command";',
      [root + "/node_modules/command/package.json"]: JSON.stringify({ name: "@poe-platform/command", version: "1.0.0" }),
      [root + "/node_modules/command/index.js"]: 'export { value } from "@fixture/nested";',
      [root + "/node_modules/command/node_modules/@fixture/nested/package.json"]: JSON.stringify({ name: "@fixture/nested", version: "1.0.0" }),
      [root + "/node_modules/command/node_modules/@fixture/nested/index.js"]: "export const value = 42;",
      [root + "/node_modules/command/node_modules/unrelated/package.json"]: "{}",
      [root + "/node_modules/peer/package.json"]: "{}"
    });
    const tree = [
      { location: "node_modules/command", path: root + "/node_modules/command", dependencies: { "@fixture/nested": "1.0.0" }, peerDependencies: { peer: "1.0.0" }, to: ["node_modules/command/node_modules/@fixture/nested", "node_modules/peer"] },
      { location: "node_modules/command/node_modules/@fixture/nested", path: root + "/node_modules/command/node_modules/@fixture/nested", optionalDependencies: { absent: "1.0.0" }, dependencies: { command: "1.0.0" }, to: ["node_modules/command"] },
      { location: "node_modules/peer", path: root + "/node_modules/peer", to: [] }
    ];
    const memory = fs;
    finalizePublicPackage(root, tree);
    expect(memory.readFileSync(root + "/dist/node_modules/command/index.js", "utf8")).toBe('export { value } from "@fixture/nested";');
    expect(memory.readFileSync(root + "/dist/node_modules/command/node_modules/@fixture/nested/index.js", "utf8")).toBe("export const value = 42;");
    expect(memory.existsSync(root + "/dist/node_modules/peer")).toBe(false);
    expect(memory.existsSync(root + "/dist/node_modules/command/node_modules/unrelated")).toBe(false);
    expect(JSON.parse(memory.readFileSync(root + "/package.json", "utf8").toString()).dependencies).toEqual({ "@poe-platform/safe-fs": "1.0.24" });
  });
  it("omits development payload while preserving executable code, types, runtime data and corresponding sources", () => {
    const root = "/archive/package";
    const retained = {
      "dist/index.js": "export const value = 42;",
      "dist/index.d.ts": "export declare const value: number;",
      "dist/node_modules/safe-bash-command-ruby/dist/runtime/ruby.wasm": "wasm",
      "dist/node_modules/safe-bash-command-ruby/dist/runtime/usr/local/lib/ruby/json.rb": "Ruby standard library",
      "dist/node_modules/safe-bash-command-ruby/THIRD_PARTY_LICENSES.txt": "license",
      "dist/node_modules/safe-bash-command-ssconvert/dist/index.js": "spreadsheet runtime",
      "dist/node_modules/safe-bash-command-ssconvert/dist/index.d.ts": "spreadsheet declarations",
      "dist/node_modules/other/dist/testing/worker-runtime-fixture.js": "unrelated runtime",
      "dist/node_modules/other/data/world.map": "runtime data",
      "dist/node_modules/other/lib/runtime.a": "unrelated asset",
      "dist/node_modules/@poe-code/media-codecs/vendor/sources/ffmpeg.tar.xz": "corresponding sources",
      "dist/node_modules/@poe-code/media-codecs/vendor/NOTICE.md": "notice",
    };
    const omitted = [
      "dist/index.js.map",
      "dist/index.d.ts.map",
      "dist/node_modules/other/index.mjs.map",
      "dist/node_modules/other/index.cjs.map",
      "dist/node_modules/other/index.d.mts.map",
      "dist/node_modules/other/index.d.cts.map",
      "dist/node_modules/safe-bash-command-ruby/dist/runtime/usr/local/lib/libruby-static.a",
      "dist/node_modules/safe-bash-command-ssconvert/dist/testing/worker-runtime-fixture.js",
    ];
    vol.reset();
    vol.fromJSON(Object.fromEntries([
      ...Object.entries(retained), ...omitted.map(filename => [filename, "development artifact"]),
    ].map(([filename, contents]) => [root + "/" + filename, contents])));

    removeDevelopmentArtifacts(root);
    removeDevelopmentArtifacts(root);

    for (const [filename, contents] of Object.entries(retained)) {
      expect(fs.readFileSync(root + "/" + filename, "utf8")).toBe(contents);
    }
    for (const filename of omitted) expect(fs.existsSync(root + "/" + filename)).toBe(false);
  });

  it("does not ask installers to resolve bundled private aliases", () => {
    const manifest = {
      dependencies: {
        "@poe-code/xml-ast": "npm:@poe-platform/xml-ast@0.0.1",
        saxes: "6.0.0",
        "@poe-platform/safe-fs": "1.0.15"
      },
      bundleDependencies: ["@poe-code/xml-ast", "saxes"]
    };
    const result = publicBundledManifest(manifest);
    expect(result.dependencies).toEqual({ "@poe-platform/safe-fs": "1.0.15" });
    expect(result.bundleDependencies).toBeUndefined();
    expect(manifest.dependencies["@poe-code/xml-ast"]).toBe("npm:@poe-platform/xml-ast@0.0.1");
  });

  it("also removes bundled optional requests while preserving public peers", () => {
    const manifest = {
      dependencies: { public: "1.0.0" },
      optionalDependencies: { internal: "npm:@poe-platform/internal@0.0.1" },
      bundledDependencies: ["internal"],
      peerDependencies: { yaml: "2.9.0" },
      peerDependenciesMeta: { yaml: { optional: true } }
    };
    expect(publicBundledManifest(manifest)).toEqual({
      dependencies: manifest.dependencies,
      optionalDependencies: {},
      peerDependencies: manifest.peerDependencies,
      peerDependenciesMeta: manifest.peerDependenciesMeta
    });
  });

  it("keeps ordinary unbundled npm dependencies intact", () => {
    const manifest = { dependencies: { saxes: "6.0.0" } };
    expect(publicBundledManifest(manifest)).toEqual(manifest);
  });
});
