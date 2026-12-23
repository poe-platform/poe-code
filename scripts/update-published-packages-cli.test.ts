import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { afterEach, expect, it, vi } from "vitest";
import { fs, vol } from "memfs";

vi.mock("node:fs", async () => ({ default: (await import("memfs")).fs }));
vi.mock("node:child_process", () => ({ execFileSync: vi.fn() }));

const argv = process.argv;
const root = fileURLToPath(new URL("../", import.meta.url));
const directory = path.join(root, "packages/safe-bash");

afterEach(() => {
  process.argv = argv;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vol.reset();
});

it("refreshes a standalone package lock using the same private registry as the metadata lookup", async () => {
  vol.fromJSON({
    "package.json": JSON.stringify({ workspaces: [] }),
    ".npmrc": "@poe-platform:registry=https://npm.pkg.github.com\n",
    "packages/safe-bash/package.json": JSON.stringify({
      name: "@poe-platform/safe-bash",
      private: true,
      dependencies: { engine: "npm:@poe-platform/engine@0.0.1" }
    }),
    "packages/safe-bash/package-lock.json": "{}",
    "packages/engine/package.json": JSON.stringify({ name: "engine", private: true })
  }, root);
  vi.stubEnv("GH_PACKAGES_TOKEN", "test-token");
  const fetch = vi.fn(async () => ({
    ok: true,
    json: async () => ({
      "dist-tags": { latest: "0.0.2" },
      versions: { "0.0.2": { name: "@poe-platform/engine", version: "0.0.2" } }
    })
  }));
  vi.stubGlobal("fetch", fetch);
  vi.spyOn(console, "log").mockImplementation(() => {});
  process.argv = [process.execPath, fileURLToPath(new URL("./update-published-packages.mjs", import.meta.url)), "engine"];
  vi.resetModules();

  await import("./update-published-packages.mjs");

  expect(fetch).toHaveBeenCalledExactlyOnceWith("https://npm.pkg.github.com/%40poe-platform%2Fengine", {
    headers: { authorization: "Bearer test-token" }
  });
  expect(execFileSync).toHaveBeenCalledTimes(1);
  const [command, args, options] = vi.mocked(execFileSync).mock.calls[0]!;
  expect(command).toBe("npm");
  expect(args).toEqual([
    "install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund",
    "--@poe-platform:registry=https://npm.pkg.github.com"
  ]);
  expect(options?.cwd).toBe(directory);
  expect(JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8") as string).dependencies.engine)
    .toBe("npm:@poe-platform/engine@0.0.2");
  expect(fs.existsSync(path.join(directory, ".npmrc"))).toBe(false);
});
