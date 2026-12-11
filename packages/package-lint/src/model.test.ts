import { expect, it, vi } from "vitest";
import { loadBuildView, loadWorkspace, parseMetafile } from "./model.js";
import { memLintFs, pkgJson } from "./fixtures.js";
import { createNpmPacklistProvider } from "./packlist.js";

it("loads emitted XML streaming declarations through the guarded build view", async () => {
  const fs = memLintFs({
    "/repo/dist/metafile.json": pkgJson({ canonicalBundle: {} }),
    "/repo/dist/types/xml-ast/index.d.ts": 'export * from "./stream.js";',
    "/repo/dist/types/xml-ast/stream.d.ts": 'import { XmlLimitError } from "./errors.js";',
    "/repo/dist/types/xml-ast/errors.d.ts": "export declare class XmlLimitError extends Error {}"
  });

  const build = await loadBuildView(fs, "/repo");

  expect(build?.metafile.canonicalTypes).toEqual({
    "dist/types/xml-ast/index.d.ts": ["./stream.js"],
    "dist/types/xml-ast/stream.d.ts": ["./errors.js"],
    "dist/types/xml-ast/errors.d.ts": []
  });
});

it("preserves raw external specifiers and canonical producer evidence", () => {
  const canonicalBundle = {
    entryPoints: ["packages/safe-fs/src/index.ts"],
    metafile: { outputs: {} }
  };
  const build = parseMetafile({
    outputs: {
      "dist/index.js": {
        imports: [
          { path: "poe-code/safe-fs", external: true },
          { path: "node:nonexistent", external: true },
          { path: "file:///tmp/evil.js", external: true, kind: "dynamic-import" }
        ]
      }
    },
    canonicalBundle
  });
  expect(build.externalImports).toEqual(
    new Set(["poe-code/safe-fs", "node:nonexistent", "file:///tmp/evil.js"])
  );
  expect(build.metafile.canonicalBundle).toEqual(canonicalBundle);
  expect(build.externals).toContain("file:");
});

it.each([
  ["packages/safe-fs", "/outside/package"],
  ["dist/types/safe-fs", "/outside/package/dist"],
  ["dist/types/safe-fs/nested", "/outside/package/dist/nested"],
  ["dist/types/safe-fs/index.d.ts", "/outside/package/dist/index.d.ts"],
  ["dist/types/xml-ast/stream.d.ts", "/outside/package/dist/index.d.ts"],
  ["dist/types/xml-ast/errors.d.ts", "/outside/package/dist/index.d.ts"]
])(
  "rejects canonical declaration symlink %s before traversal or payload reads",
  async (link, target) => {
    const fs = memLintFs(
      {
        "/repo/dist/metafile.json": pkgJson({ canonicalBundle: {} }),
        "/outside/package/dist/index.d.ts": "export type Held = string;",
        "/outside/package/dist/nested/index.d.ts": "export type Held = string;"
      },
      { [`/repo/${link}`]: target }
    );
    const readFile = vi.spyOn(fs, "readFile");
    const readdir = vi.spyOn(fs, "readdir");

    await expect(loadBuildView(fs, "/repo")).rejects.toThrow("Unsupported source");

    expect(readFile.mock.calls.filter(([file]) => file.endsWith(".d.ts"))).toEqual([]);
    expect(
      readdir.mock.calls.filter(
        ([file]) => file === `/repo/${link}` || file.startsWith(`/repo/${link}/`)
      )
    ).toEqual([]);
  }
);

it.each(["lstat", "realpath"] as const)(
  "rejects canonical declaration collection without %s metadata before payload reads",
  async (method) => {
    const fs = memLintFs({
      "/repo/dist/metafile.json": pkgJson({ canonicalBundle: {} }),
      "/repo/dist/types/safe-fs/index.d.ts": "export {};"
    });
    fs[method] = undefined;
    const readFile = vi.spyOn(fs, "readFile");

    await expect(loadBuildView(fs, "/repo")).rejects.toThrow("metadata support");

    expect(readFile.mock.calls).toEqual([["/repo/dist/metafile.json"]]);
  }
);

it.each(["special", "canonical-escape", "excluded-identity"])(
  "rejects canonical declaration %s metadata before reading the declaration",
  async (defect) => {
    const target = "/repo/dist/types/safe-fs/index.d.ts";
    const held = "/repo/packages/safe-fs/src/held.d.ts";
    const fs = memLintFs({
      "/repo/dist/metafile.json": pkgJson({ browserCanonicalBundle: {} }),
      "/repo/packages/safe-fs/package.json": pkgJson({
        name: "@poe-code/safe-fs",
        poeCode: { packageLint: { sourceExclude: ["src/held.d.ts"] } }
      }),
      [target]: "export {};",
      [held]: "export type Held = string;"
    });
    const lstat = fs.lstat!.bind(fs);
    const realpath = fs.realpath!.bind(fs);
    fs.lstat = async (file) => {
      if (file === target && defect === "excluded-identity") return lstat(held);
      const stat = await lstat(file);
      if (file === target && defect === "special") {
        return {
          ...stat,
          isFile: () => false,
          isDirectory: () => false,
          isSymbolicLink: () => false
        };
      }
      return stat;
    };
    fs.realpath = (file) =>
      file === target && defect === "canonical-escape"
        ? Promise.resolve("/outside/held.d.ts")
        : realpath(file);
    const readFile = vi.spyOn(fs, "readFile");

    await expect(loadBuildView(fs, "/repo")).rejects.toThrow();

    expect(readFile).not.toHaveBeenCalledWith(target);
    expect(readFile).not.toHaveBeenCalledWith(held);
  }
);

it("validates canonical package exclusions before reading declarations", async () => {
  const target = "/repo/dist/types/safe-fs/index.d.ts";
  const fs = memLintFs({
    "/repo/dist/metafile.json": pkgJson({ canonicalBundle: {} }),
    "/repo/packages/safe-fs/package.json": pkgJson({
      name: "@poe-code/safe-fs",
      poeCode: { packageLint: { sourceExclude: ["src"] } }
    }),
    [target]: "export {};"
  });
  const readFile = vi.spyOn(fs, "readFile");

  await expect(loadBuildView(fs, "/repo")).rejects.toThrow("sourceExclude");

  expect(readFile).not.toHaveBeenCalledWith(target);
});

it.each([undefined, null, false, 0, -0, "", Number.NaN])(
  "preserves canonical declaration payload failure identity %s",
  async (reason) => {
    const target = "/repo/dist/types/safe-fs/index.d.ts";
    const fs = memLintFs({
      "/repo/dist/metafile.json": pkgJson({ canonicalBundle: {} }),
      [target]: "export {};"
    });
    const readFile = fs.readFile.bind(fs);
    const rejectedRead = vi.fn<() => Promise<string>>().mockRejectedValue(reason);
    fs.readFile = (file) => (file === target ? rejectedRead() : readFile(file));
    let failed = false;
    try {
      await loadBuildView(fs, "/repo");
    } catch (error) {
      failed = true;
      expect(Object.is(error, reason)).toBe(true);
    }
    expect(failed).toBe(true);
  }
);

it.each([false, true])(
  "expands declaration-only files with explicit CLI provider: %s",
  async (explicit) => {
    const fs = memLintFs({
      "/repo/package.json": pkgJson({
        name: "poe-code",
        files: ["dist/types/safe-fs/**/*.d.ts"]
      }),
      "/repo/packages/safe-fs/package.json": pkgJson({ name: "@poe-code/safe-fs", private: true }),
      "/repo/dist/types/safe-fs/index.d.ts": 'export * from "./nested/contracts.js";',
      "/repo/dist/types/safe-fs/nested/contracts.d.ts": "export interface FileSystem {}",
      "/repo/dist/types/safe-fs/index.js": "throw new Error('second implementation');"
    });
    const model = await loadWorkspace(
      fs,
      "/repo",
      explicit ? { packlistProvider: createNpmPacklistProvider(fs) } : {}
    );
    expect(model.packageFiles.get(".")!.files).toEqual(
      new Set(["dist/types/safe-fs/index.d.ts", "dist/types/safe-fs/nested/contracts.d.ts", "package.json"])
    );
  }
);

it("does not replace an authoritative provider's omitted declarations with source allowlist matches", async () => {
  const model = await loadWorkspace(
    memLintFs({
      "/repo/package.json": pkgJson({
        name: "poe-code",
        files: ["dist/types/safe-fs/**/*.d.ts"]
      }),
      "/repo/dist/types/safe-fs/index.d.ts": "export {};"
    }),
    "/repo",
    {
      packlistProvider: {
        async listPackageFiles() {
          return new Set();
        }
      }
    }
  );
  expect(model.packageFiles.get(".")!.files).toEqual(new Set());
});

it("does not inspect private native assets when the published bundle has no canonical runtime", async () => {
  const fs = memLintFs({
    "/repo/dist/metafile.json": pkgJson({ inputs: {}, outputs: {} }),
    "/repo/packages/safe-fs/native/assets.json": "{}"
  });
  const lstat = vi.spyOn(fs, "lstat");
  const build = await loadBuildView(fs, "/repo");
  expect(build?.metafile.canonicalNativeAssets).toBeUndefined();
  expect(lstat).not.toHaveBeenCalled();
});

it("does not inspect private native assets for public filesystem re-exports", async () => {
  const fs = memLintFs({
    "/repo/dist/metafile.json": pkgJson({ canonicalBundle: {
      entryPoints: ["public-safe-fs:@poe-platform/safe-fs"],
      metafile: { inputs: {}, outputs: {} }
    } }),
    "/repo/packages/safe-fs/native/assets.json": "{}"
  });
  const lstat = vi.spyOn(fs, "lstat");
  const build = await loadBuildView(fs, "/repo");
  expect(build?.metafile.canonicalNativeAssets).toBeUndefined();
  expect(lstat.mock.calls.some(([file]) => file.includes("/native"))).toBe(false);
});

it("checks only declared workspaces without reading excluded package sources", async () => {
  const fs = memLintFs({
    "/repo/package.json": pkgJson({ name: "root", workspaces: ["packages/consumer"] }),
    "/repo/packages/consumer/package.json": pkgJson({ name: "consumer" }),
    "/repo/packages/independent/package.json": pkgJson({ name: "independent", private: true }),
    "/repo/packages/independent/src/index.ts": "throw new Error('independent source');"
  });
  const readFile = vi.spyOn(fs, "readFile");
  const model = await loadWorkspace(fs, "/repo");
  expect(model.packages.map(pkg => pkg.name)).toEqual(["consumer"]);
  expect(model.byName.has("independent")).toBe(false);
  expect(model.byDir.get("packages/independent")?.name).toBe("independent");
  expect(readFile.mock.calls.filter(([filename]) => filename.startsWith("/repo/packages/independent/")
    && !filename.endsWith("/package.json"))).toEqual([]);
});

it("preserves the wildcard workspace package set", async () => {
  const model = await loadWorkspace(memLintFs({
    "/repo/package.json": pkgJson({ name: "root", workspaces: ["packages/*"] }),
    "/repo/packages/alpha/package.json": pkgJson({ name: "alpha" }),
    "/repo/packages/beta/package.json": pkgJson({ name: "beta" })
  }), "/repo");
  expect(model.packages.map(pkg => pkg.name)).toEqual(["alpha", "beta"]);
});
