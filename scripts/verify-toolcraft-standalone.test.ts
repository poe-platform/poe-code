import path from "node:path";
import os from "node:os";
import { vol } from "memfs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { execFileSync, runNpm } = vi.hoisted(() => ({
  execFileSync: vi.fn(), runNpm: vi.fn()
}));
vi.mock("node:child_process", () => ({ execFileSync }));
vi.mock("node:fs", async () => (await import("memfs")).fs);
vi.mock("./npm-command.mjs", () => ({ runNpm }));

const root = path.resolve(import.meta.dirname, "..");
const installedIdentity = "@poe-platform/toolcraft-schema";
const installReached = new Error("artifact validation passed; consumer installation starts");
let bundledName: string;
let compositionName: string;
let compositionVersions: string[];

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vol.reset();
  vol.mkdirSync(os.tmpdir(), { recursive: true });
  vol.fromJSON({
    [path.join(root, "package.json")]: JSON.stringify({ workspaces: ["packages/toolcraft"] }),
    [path.join(root, "packages/toolcraft/package.json")]: JSON.stringify({
      name: "toolcraft", bundleDependencies: ["toolcraft-schema"],
      optionalDependencies: { "toolcraft-schema": `npm:${installedIdentity}@0.0.1` }
    }),
    [path.join(root, "packages/toolcraft-schema/package.json")]: JSON.stringify({
      name: "toolcraft-schema", version: "1.0.0", license: "MIT"
    })
  });
  bundledName = installedIdentity;
  compositionName = installedIdentity;
  compositionVersions = ["0.0.1"];
  runNpm.mockImplementation((args: string[]) => {
    if (args[0] === "pack") return JSON.stringify([{ filename: `${path.basename(args[1])}.tgz` }]);
    throw installReached;
  });
  execFileSync.mockImplementation((_command: string, args: string[]) => {
    if (args[0] === "-tzf") return [
      "dist/index.js", "dist/cli.js", "dist/design.js", "dist/file-change-renderer.js",
      "dist/http.js", "dist/bin/generate.js", "composition.json", "LICENSE",
      "dist/node_modules/toolcraft-schema/package.json", "dist/node_modules/toolcraft-design/package.json"
    ].map(entry => `package/${entry}`).join("\n");
    if (args[2] === "package/composition.json") return JSON.stringify({
      schemaVersion: 1,
      packages: [
        { name: "toolcraft", version: "1.0.0", license: "MIT" },
        ...compositionVersions.map(version => ({ name: compositionName, version, license: "MIT" }))
      ]
    });
    if (args[2] === "package/dist/node_modules/toolcraft-schema/package.json") return JSON.stringify({
      name: bundledName, version: "0.0.1", license: "MIT"
    });
    return JSON.stringify({
      name: "toolcraft", version: "1.0.0", license: "MIT",
      toolcraftComposition: "./composition.json"
    });
  });
});

afterEach(() => vol.reset());

it.each([false, true])("validates an alias independently of excluded source private=%s", async (privateSource) => {
  vol.writeFileSync(path.join(root, "packages/toolcraft-schema/package.json"), JSON.stringify({
    name: "toolcraft-schema", version: "1.0.0", license: "MIT", private: privateSource
  }));
  await expect(import("./verify-toolcraft-standalone.mjs")).rejects.toBe(installReached);
  expect(runNpm.mock.calls.at(-1)?.[0][0]).toBe("install");
});

it("rejects a bundle that substitutes the import name for the declared registry alias", async () => {
  bundledName = "toolcraft-schema";
  await expect(import("./verify-toolcraft-standalone.mjs")).rejects.toThrow("registry identity");
  expect(runNpm.mock.calls.every(([args]) => args[0] === "pack")).toBe(true);
});

it("rejects composition metadata that reports the import name instead of the registry identity", async () => {
  compositionName = "toolcraft-schema";
  await expect(import("./verify-toolcraft-standalone.mjs")).rejects.toThrow("exact version for toolcraft-schema");
});

it("validates the bundled version when composition includes another version of the same package", async () => {
  compositionVersions = ["0.0.1", "0.0.2"];
  await expect(import("./verify-toolcraft-standalone.mjs")).rejects.toBe(installReached);
});

it("rejects composition metadata that only includes another version of the bundled package", async () => {
  compositionVersions = ["0.0.2"];
  await expect(import("./verify-toolcraft-standalone.mjs")).rejects.toThrow("exact version for toolcraft-schema");
});
