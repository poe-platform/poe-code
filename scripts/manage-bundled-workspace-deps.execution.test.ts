import path from "node:path";
import { fileURLToPath } from "node:url";
import { vol } from "memfs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { execFileSync } = vi.hoisted(() => ({ execFileSync: vi.fn() }));

vi.mock("node:child_process", () => ({ execFileSync }));
vi.mock("node:fs", async () => {
  const { fs, vol } = await import("memfs");
  return {
    ...fs,
    cpSync: (source: string, target: string) => vol.fromJSON(vol.toJSON([source], {}, true), target)
  };
});

const scriptPath = fileURLToPath(new URL("./manage-bundled-workspace-deps.mjs", import.meta.url));
const root = path.dirname(path.dirname(scriptPath));
const packageDir = path.join(root, "packages", "pack-fixture");
const dependencyDir = path.join(root, "packages", "pack-dependency");
const originalArgv = process.argv;
const dependency = { name: "pack-dependency", version: "1.0.0", license: "MIT" };

beforeEach(() => {
  vi.resetModules();
  execFileSync.mockReset();
  vol.reset();
  vol.fromJSON({
    [path.join(root, "package.json")]: JSON.stringify({ workspaces: ["packages/*"] }),
    [path.join(packageDir, "package.json")]: JSON.stringify({
      name: "pack-fixture", version: "1.0.0", license: "MIT"
    }),
    [path.join(packageDir, "dist", "composition.json")]: "original composition",
    [path.join(dependencyDir, "package.json")]: JSON.stringify(dependency)
  });
  process.argv = [process.execPath, scriptPath, "prepare", packageDir, dependency.name];
  execFileSync.mockImplementation((command: string, args: string[]) => {
    if (command === "tar") {
      const destination = path.join(args[args.indexOf("-C") + 1], "package");
      vol.mkdirSync(destination, { recursive: true });
      vol.writeFileSync(path.join(destination, "package.json"), JSON.stringify(dependency));
      return "";
    }
    return JSON.stringify([{ filename: "pack-dependency-1.0.0.tgz" }]);
  });
});

afterEach(() => {
  process.argv = originalArgv;
  vi.unstubAllEnvs();
  vol.reset();
});

describe("bundled workspace packaging execution", () => {
  it("ships private dependencies beside runtime files without registry requests and restores the source manifest", async () => {
    const manifestPath = path.join(packageDir, "package.json");
    const original = JSON.stringify({
      name: "pack-fixture", version: "1.0.0", license: "MIT",
      dependencies: { [dependency.name]: "npm:@private/dependency@1.0.0", public: "2.0.0" },
      bundleDependencies: [dependency.name],
      peerDependencies: { "@poe-platform/safe-fs": "^1.0.43" }
    });
    vol.writeFileSync(manifestPath, original);

    await import("./manage-bundled-workspace-deps.mjs");

    const packed = JSON.parse(vol.readFileSync(manifestPath, "utf8") as string);
    expect(packed.dependencies).toEqual({ public: "2.0.0" });
    expect(packed).not.toHaveProperty("bundleDependencies");
    expect(packed.peerDependencies).toEqual({ "@poe-platform/safe-fs": "^1.0.43" });
    const runtime = path.join(packageDir, "dist/node_modules", dependency.name, "package.json");
    expect(vol.existsSync(runtime)).toBe(true);

    vi.resetModules();
    vi.stubEnv("npm_command", "publish");
    process.argv = [process.execPath, scriptPath, "cleanup-after-pack", packageDir, dependency.name];
    await import("./manage-bundled-workspace-deps.mjs");
    expect(JSON.parse(vol.readFileSync(manifestPath, "utf8") as string)).toEqual(packed);
    expect(vol.existsSync(runtime)).toBe(true);

    vi.resetModules();
    process.argv = [process.execPath, scriptPath, "cleanup", packageDir];
    await import("./manage-bundled-workspace-deps.mjs");
    expect(vol.readFileSync(manifestPath, "utf8")).toBe(original);
    expect(vol.existsSync(runtime)).toBe(false);
  });

  it("packs a dependency declared as an exact workspace", async () => {
    vol.writeFileSync(path.join(root, "package.json"), JSON.stringify({
      workspaces: ["packages/pack-fixture", "packages/pack-dependency"]
    }));

    await import("./manage-bundled-workspace-deps.mjs");

    expect(execFileSync.mock.calls[0][1]).toContain(dependencyDir);
    expect(JSON.parse(vol.readFileSync(path.join(packageDir, "dist/node_modules", dependency.name, "package.json"), "utf8") as string).version)
      .toBe("1.0.0");
  });

  it("bundles the installed release when matching source is outside the root workspaces", async () => {
    vol.writeFileSync(path.join(root, "package.json"), JSON.stringify({
      workspaces: ["packages/pack-fixture"]
    }));
    const installed = { ...dependency, name: "@published/pack-dependency", version: "2.0.0" };
    const installedDir = path.join(root, "node_modules", dependency.name);
    vol.mkdirSync(path.join(installedDir, "dist"), { recursive: true });
    vol.writeFileSync(path.join(installedDir, "package.json"), JSON.stringify(installed));
    vol.writeFileSync(path.join(installedDir, "dist", "index.js"), "export const published = true;");

    await import("./manage-bundled-workspace-deps.mjs");

    expect(execFileSync).not.toHaveBeenCalled();
    const bundledDir = path.join(packageDir, "dist/node_modules", dependency.name);
    expect(vol.readFileSync(path.join(bundledDir, "dist", "index.js"), "utf8"))
      .toBe("export const published = true;");
    expect(JSON.parse(vol.readFileSync(path.join(bundledDir, "package.json"), "utf8") as string))
      .toEqual(installed);
    expect(JSON.parse(vol.readFileSync(path.join(packageDir, "composition.json"), "utf8") as string).packages)
      .toContainEqual({ name: installed.name, version: installed.version, license: installed.license });
  });

  it.each([true, false])("uses the declared SafeFS peer for installed bundles: %s", async (hasPeer) => {
    vol.writeFileSync(path.join(root, "package.json"), JSON.stringify({
      workspaces: ["packages/pack-fixture"]
    }));
    vol.writeFileSync(path.join(packageDir, "package.json"), JSON.stringify({
      name: "pack-fixture", version: "1.0.0", license: "MIT",
      ...(hasPeer ? { peerDependencies: { "@poe-platform/safe-fs": "1.0.43" } } : {})
    }));
    const installedDir = path.join(root, "node_modules", dependency.name);
    const filesystem = { name: "@poe-code/safe-fs", version: "1.0.1", license: "MIT" };
    const installed = {
      ...dependency,
      dependencies: { "@poe-code/safe-fs": "1.0.1" },
      bundleDependencies: ["@poe-code/safe-fs"]
    };
    vol.fromJSON({
      [path.join(installedDir, "package.json")]: JSON.stringify(installed),
      [path.join(installedDir, "dist/index.js")]: 'export { BytePath } from "@poe-code/safe-fs/core";',
      [path.join(installedDir, "dist/index.d.ts")]: 'export type FS = import("@poe-code/safe-fs/contracts").FuseFileSystem;',
      [path.join(installedDir, "node_modules/@poe-platform/safe-fs/package.json")]: JSON.stringify({
        ...filesystem, name: "@poe-platform/safe-fs"
      }),
      [path.join(root, "node_modules/@poe-code/safe-fs/package.json")]: JSON.stringify(filesystem)
    });

    await import("./manage-bundled-workspace-deps.mjs");

    const bundledDir = path.join(packageDir, "dist/node_modules", dependency.name);
    const specifier = hasPeer ? "@poe-platform/safe-fs" : "@poe-code/safe-fs";
    expect(vol.readFileSync(path.join(bundledDir, "dist/index.js"), "utf8"))
      .toBe(`export { BytePath } from "${specifier}/core";`);
    expect(vol.readFileSync(path.join(bundledDir, "dist/index.d.ts"), "utf8"))
      .toBe(`export type FS = import("${specifier}/contracts").FuseFileSystem;`);
    const manifest = JSON.parse(vol.readFileSync(path.join(bundledDir, "package.json"), "utf8") as string);
    expect(manifest.dependencies).toEqual({ [specifier]: hasPeer ? "1.0.43" : "1.0.1" });
    expect(manifest.bundleDependencies).toEqual(hasPeer ? undefined : ["@poe-code/safe-fs"]);
    expect(vol.existsSync(path.join(packageDir, "dist/node_modules/@poe-code/safe-fs"))).toBe(!hasPeer);
    expect(vol.existsSync(path.join(bundledDir, "node_modules/@poe-platform/safe-fs"))).toBe(!hasPeer);
    const composition = JSON.parse(vol.readFileSync(path.join(packageDir, "composition.json"), "utf8") as string);
    expect(composition.packages.some(({ name }: { name: string }) => name.includes("safe-fs"))).toBe(!hasPeer);
    expect(vol.readFileSync(path.join(installedDir, "package.json"), "utf8"))
      .toBe(JSON.stringify(installed));
    expect(vol.existsSync(path.join(installedDir, "node_modules/@poe-platform/safe-fs"))).toBe(true);
  });

  it("uses shipped sibling dependencies instead of stale installed registry requirements", async () => {
    vol.writeFileSync(path.join(root, "package.json"), JSON.stringify({
      workspaces: ["packages/pack-fixture"]
    }));
    const installed = {
      ...dependency,
      dependencies: { schema: "0.0.969", external: "^2.0.0" },
      optionalDependencies: { schema: "0.0.969" },
      peerDependencies: { schema: "0.0.969" }
    };
    const installedManifest = path.join(root, "node_modules", dependency.name, "package.json");
    vol.fromJSON({
      [installedManifest]: JSON.stringify(installed),
      [path.join(root, "node_modules/schema/package.json")]: JSON.stringify({
        name: "@published/schema", version: "1.0.0", license: "MIT"
      })
    });
    process.argv.push("schema");

    await import("./manage-bundled-workspace-deps.mjs");

    expect(JSON.parse(vol.readFileSync(path.join(packageDir, "dist/node_modules", dependency.name, "package.json"), "utf8") as string))
      .toEqual({ ...dependency, dependencies: { external: "^2.0.0" } });
    expect(JSON.parse(vol.readFileSync(path.join(packageDir, "dist/node_modules/schema/package.json"), "utf8") as string).version)
      .toBe("1.0.0");
    expect(vol.readFileSync(installedManifest, "utf8")).toBe(JSON.stringify(installed));
  });

  it("normalizes nested private bundle references while preserving their files", async () => {
    const nestedName = "nested-private";
    vol.mkdirSync(path.join(root, "packages", nestedName), { recursive: true });
    vol.writeFileSync(path.join(root, "packages", nestedName, "package.json"), JSON.stringify({
      name: nestedName, version: "1.0.0", license: "MIT", private: true
    }));
    execFileSync.mockImplementation((command: string, args: string[]) => {
      if (command === "tar") {
        const destination = path.join(args[args.indexOf("-C") + 1], "package");
        const nestedDir = path.join(destination, "node_modules", nestedName);
        vol.mkdirSync(nestedDir, { recursive: true });
        vol.writeFileSync(path.join(destination, "package.json"), JSON.stringify({
          ...dependency,
          optionalDependencies: { [nestedName]: `file:./node_modules/${nestedName}` },
          dependencies: { "registry-dependency": "^2.0.0" },
          bundleDependencies: [nestedName]
        }));
        vol.writeFileSync(path.join(nestedDir, "package.json"), JSON.stringify({
          private: true, license: "MIT", exports: "./index.js"
        }));
        return "";
      }
      return JSON.stringify([{ filename: "pack-dependency-1.0.0.tgz" }]);
    });

    await import("./manage-bundled-workspace-deps.mjs");

    const installedDir = path.join(packageDir, "dist/node_modules", dependency.name);
    expect(JSON.parse(vol.readFileSync(path.join(installedDir, "package.json"), "utf8") as string))
      .toEqual({
        ...dependency,
        dependencies: { "registry-dependency": "^2.0.0" },
        optionalDependencies: { [nestedName]: "*" },
        bundleDependencies: [nestedName]
      });
    expect(JSON.parse(vol.readFileSync(path.join(installedDir, "node_modules", nestedName, "package.json"), "utf8") as string))
      .toEqual({ private: true, license: "MIT", exports: "./index.js" });
    expect(JSON.parse(vol.readFileSync(path.join(packageDir, "composition.json"), "utf8") as string).packages)
      .toContainEqual({ name: nestedName, version: "1.0.0", license: "MIT" });
  });

  it.each([
    "/compatible/npm/bin/npm-cli.js",
    "/manager with spaces/npm-cli.js",
    "/manager-λ/npm-cli.js",
    undefined,
    ""
  ])("retains the invoking npm executable %s without changing archive arguments", async (npmExecPath) => {
    vi.stubEnv("npm_execpath", npmExecPath);

    await import("./manage-bundled-workspace-deps.mjs");

    expect(execFileSync).toHaveBeenCalledTimes(2);
    const [command, args, options] = execFileSync.mock.calls[0];
    expect(command).toBe(npmExecPath ? process.execPath : "npm");
    expect(args).toEqual([
      ...(npmExecPath ? [npmExecPath] : []),
      "pack", dependencyDir, "--json", "--pack-destination", expect.any(String), "--dry-run=false"
    ]);
    expect(options).toEqual({ cwd: root, encoding: "utf8" });
    expect(execFileSync.mock.calls[1][0]).toBe("tar");
    expect(process.env.npm_execpath).toBe(npmExecPath);
    expect(JSON.parse(vol.readFileSync(path.join(packageDir, "dist", "composition.json"), "utf8") as string))
      .toMatchObject({ schemaVersion: 1, packages: expect.arrayContaining([dependency]) });

    vi.resetModules();
    process.argv = [process.execPath, scriptPath, "cleanup", packageDir];
    await import("./manage-bundled-workspace-deps.mjs");

    expect(execFileSync).toHaveBeenCalledTimes(2);
    expect(vol.existsSync(path.join(packageDir, "node_modules"))).toBe(false);
    expect(vol.existsSync(path.join(packageDir, ".bundled-workspace-deps.json"))).toBe(false);
    expect(vol.readFileSync(path.join(packageDir, "dist", "composition.json"), "utf8"))
      .toBe("original composition");
  });

  it.each(["/compatible/npm/bin/npm-cli.js", undefined])(
    "propagates the selected manager failure without invoking tar (%s)",
    async (npmExecPath) => {
      vi.stubEnv("npm_execpath", npmExecPath);
      const failure = new Error("pack failed");
      execFileSync.mockImplementation(() => { throw failure; });

      await expect(import("./manage-bundled-workspace-deps.mjs")).rejects.toBe(failure);

      expect(execFileSync).toHaveBeenCalledTimes(1);
      expect(execFileSync.mock.calls[0][0]).toBe(npmExecPath ? process.execPath : "npm");
      expect(vol.existsSync(path.join(packageDir, ".bundled-workspace-deps.json"))).toBe(false);
      expect(vol.readFileSync(path.join(packageDir, "dist", "composition.json"), "utf8"))
        .toBe("original composition");
    }
  );
});
