import path from "node:path";
import { fileURLToPath } from "node:url";
import { createFsFromVolume, Volume } from "memfs";
import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  fs: undefined as unknown as ReturnType<typeof createFsFromVolume>["promises"],
  builds: [] as { alias: Record<string, string>; external: string[] }[],
  installedEntry: ""
}));
vi.mock("node:fs/promises", () => Object.fromEntries(
  ["cp", "mkdir", "readdir", "readFile", "writeFile", "copyFile", "lstat", "realpath"].map(name => [
    name, (...args: unknown[]) => Reflect.apply(state.fs[name as keyof typeof state.fs] as (...args: unknown[]) => unknown, state.fs, args)
  ])
));
vi.mock("node:module", () => ({ createRequire: () => ({ resolve: (name: string) => {
  expect(name).toBe("terminal-png");
  return state.installedEntry;
} }) }));
vi.mock("esbuild", () => ({ build: async (options: { outdir: string; alias: Record<string, string>; external: string[] }) => {
  state.builds.push(options);
  await state.fs.mkdir(options.outdir, { recursive: true });
  await state.fs.writeFile(path.join(options.outdir, "cli.js"), "export {};\n");
} }));

const root = fileURLToPath(new URL("../", import.meta.url));
const pilot = path.join(root, "packages/terminal-pilot");
beforeEach(() => {
  vi.resetModules();
  state.builds = [];
  state.installedEntry = path.join(pilot, "node_modules/terminal-png/dist/index.js");
  state.fs = createFsFromVolume(Volume.fromJSON({
    [path.join(root, "package.json")]: JSON.stringify({ workspaces: ["packages/terminal-pilot", "packages/retained"] }),
    [path.join(pilot, "package.json")]: JSON.stringify({ name: "terminal-pilot", version: "1.0.0", dependencies: { "terminal-png": "1.0.0" } }),
    [path.join(root, "packages/retained/package.json")]: JSON.stringify({ name: "retained", exports: { "./cli": { import: "./dist/cli.js" } }, dependencies: { "runtime-lib": "1.0.0" } }),
    [path.join(root, "packages/safe-bash/package.json")]: JSON.stringify({ name: "@poe-platform/safe-bash", dependencies: { "unrelated-runtime": "1.0.0" } }),
    [path.join(root, "packages/terminal-png/package.json")]: JSON.stringify({ name: "terminal-png" }),
    [path.join(root, "packages/terminal-png/assets/font.ttf")]: "unpublished-font",
    [path.join(pilot, "node_modules/terminal-png/assets/font.ttf")]: "published-font",
    [path.join(pilot, "src/cli.ts")]: "export {};",
    [path.join(pilot, "src/templates/terminal-pilot.md")]: "template"
  })).promises;
});

it("terminal-pilot only aliases declared root workspaces", async () => {
  await import("../packages/terminal-pilot/scripts/build.mjs");
  const graph = state.builds[0]!;
  expect(graph.alias.retained).toBe(path.join(root, "packages/retained/src"));
  expect(graph.alias["retained/cli"]).toBe(path.join(root, "packages/retained/src/cli.ts"));
  expect(graph.alias).not.toHaveProperty("@poe-platform/safe-bash");
  expect(graph.alias).not.toHaveProperty("terminal-png");
  expect(graph.external).toContain("terminal-png");
  expect(graph.external).toContain("runtime-lib");
  expect(graph.external).not.toContain("unrelated-runtime");
});

it("terminal-pilot copies fonts from the installed terminal-png package", async () => {
  await import("../packages/terminal-pilot/scripts/build.mjs");
  await expect(state.fs.readFile(path.join(pilot, "assets/font.ttf"), "utf8"))
    .resolves.toBe("published-font");
});

it("leaves Toolcraft commands attached to the installed Toolcraft runtime", async () => {
  await state.fs.writeFile(path.join(root, "package.json"), JSON.stringify({
    workspaces: ["packages/terminal-pilot", "packages/toolcraft"]
  }));
  const manifest = JSON.parse(await state.fs.readFile(path.join(pilot, "package.json"), "utf8"));
  manifest.dependencies.toolcraft = "^1.0.0";
  await state.fs.writeFile(path.join(pilot, "package.json"), JSON.stringify(manifest));
  await state.fs.mkdir(path.join(root, "packages/toolcraft"), { recursive: true });
  await state.fs.writeFile(path.join(root, "packages/toolcraft/package.json"), JSON.stringify({
    name: "toolcraft", exports: { ".": { import: "./dist/index.js" }, "./cli": { import: "./dist/cli.js" } }
  }));
  await import("../packages/terminal-pilot/scripts/build.mjs");
  const graph = state.builds[0]!;
  expect(graph.external).toContain("toolcraft");
  expect(graph.alias).not.toHaveProperty("toolcraft");
  expect(graph.alias).not.toHaveProperty("toolcraft/cli");
});
