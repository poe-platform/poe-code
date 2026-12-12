import { describe, expect, it } from "vitest";
import { prepareLockstepRelease, selectLockstepVersion } from "./prepare-lockstep-release.mjs";

describe("prepareLockstepRelease", () => {
  it("sets every package version and exact intra-group dependency range", () => {
    const manifests = new Map([
      [
        "packages/a",
        {
          name: "a",
          version: "0.0.1",
          dependencies: { b: "*", external: "^1.0.0" },
          optionalDependencies: { c: "workspace:*" }
        }
      ],
      ["packages/b", { name: "b", version: "0.0.2", peerDependencies: { a: "*" } }],
      ["packages/c", { name: "c", version: "0.0.3" }]
    ]);

    prepareLockstepRelease(manifests, "1.2.3");

    expect(manifests.get("packages/a")).toMatchObject({
      version: "1.2.3",
      dependencies: { b: "1.2.3", external: "^1.0.0" },
      optionalDependencies: { c: "1.2.3" }
    });
    expect(manifests.get("packages/b")).toMatchObject({
      version: "1.2.3",
      peerDependencies: { a: "1.2.3" }
    });
    expect(manifests.get("packages/c")).toMatchObject({ version: "1.2.3" });
  });

  it("rejects duplicate package names", () => {
    const manifests = new Map([
      ["packages/a", { name: "same", version: "0.0.1" }],
      ["packages/b", { name: "same", version: "0.0.2" }]
    ]);

    expect(() => prepareLockstepRelease(manifests, "1.2.3")).toThrow("Duplicate package name");
  });

  it("preserves a published alias whose import name matches a release package", () => {
    const manifests = new Map([
      ["packages/toolcraft", {
        name: "toolcraft", version: "1.0.0",
        optionalDependencies: { "toolcraft-schema": "npm:@poe-platform/toolcraft-schema@0.0.1" }
      }],
      ["packages/toolcraft-schema", { name: "toolcraft-schema", version: "0.0.1" }]
    ]);

    prepareLockstepRelease(manifests, "1.0.1");

    expect(manifests.get("packages/toolcraft")).toMatchObject({
      version: "1.0.1",
      optionalDependencies: { "toolcraft-schema": "npm:@poe-platform/toolcraft-schema@0.0.1" }
    });
  });
});

describe("selectLockstepVersion", () => {
  it("keeps ordinary releases at the next shared patch", () => {
    expect(selectLockstepVersion(["0.1.909", "0.1.911", "0.1.910"])).toBe("0.1.912");
  });

  it("starts the requested major across packages at different versions", () => {
    expect(selectLockstepVersion(["0.1.910", "0.1.911"], "1")).toBe("1.0.0");
  });

  it("advances a partial major publication without another major bump", () => {
    expect(selectLockstepVersion(["0.1.911", "1.0.0"], "1")).toBe("1.0.1");
    expect(selectLockstepVersion(["0.1.911", "1.0.0", "1.0.1"], "1")).toBe("1.0.2");
  });

  it("uses the latest patch within the requested major", () => {
    expect(selectLockstepVersion(["1.2.9", "1.2.10"], "1")).toBe("1.2.11");
  });

  it("graduates a prerelease without skipping its major", () => {
    expect(selectLockstepVersion(["0.1.911", "1.0.0-rc.1"], "1")).toBe("1.0.0");
  });

  it("rejects a major older than published artifacts", () => {
    expect(() => selectLockstepVersion(["2.0.0"], "1")).toThrow("older than");
  });

  it.each(["major", "-1", "01", "1.2", "1.0.0", "1e2", " 1", "9007199254740992"])(
    "rejects an invalid target major %s", (major) => {
      expect(() => selectLockstepVersion(["0.1.911"], major)).toThrow("target major");
    }
  );

  it("rejects missing or malformed published versions", () => {
    expect(() => selectLockstepVersion([], "1")).toThrow("published versions");
    expect(() => selectLockstepVersion(["invalid"], "1")).toThrow("published versions");
  });
});
