import { describe, expect, it } from "vitest";
import { publicBundledManifest } from "./finalize-public-package.mjs";

describe("standalone public npm artifacts", () => {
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
