import path from "node:path";
import { vol } from "memfs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { execFileSync } = vi.hoisted(() => ({ execFileSync: vi.fn() }));
vi.mock("node:child_process", () => ({ execFileSync }));
vi.mock("node:fs", async () => (await import("memfs")).fs);

const root = path.resolve(import.meta.dirname, "../../..");
const originalArguments = process.argv;
let consumerDirs: string[];

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  consumerDirs = [];
  vol.reset();
  vol.fromJSON({
    [path.join(root, "package.json")]: JSON.stringify({ devDependencies: { typescript: "compiler-tarball" } }),
    [path.join(root, "node_modules/@types/node/package.json")]: JSON.stringify({ version: "25.2.2" }),
    [path.join(import.meta.dirname, "fuse-consumer.mts")]: "consumer fixture"
  });
  process.argv = [process.execPath, "smoke-test.ts"];
  execFileSync.mockImplementation((command: string, args: string[], options?: { cwd: string }) => {
    if (command === "tar") return JSON.stringify({
      name: "terminal-pilot", bin: { "terminal-pilot": "dist/cli.js" },
      dependencies: { toolcraft: "^1.0.0" }, peerDependencies: { "@poe-platform/safe-fs": "^1.0.43" }
    });
    if (command === "npm" && args[0] === "pack") return JSON.stringify([{ filename: "terminal-pilot.tgz" }]);
    if (args[0] === "install") {
      vol.fromJSON({
        [path.join(options!.cwd, "node_modules/@poe-platform/safe-fs/package.json")]:
          JSON.stringify({ name: "@poe-platform/safe-fs", version: "1.0.43" })
      });
    }
    if (args.at(-1) === "tsconfig.json") consumerDirs.push(options!.cwd);
    return "";
  });
});

it.each([
  ["npm", "@poe-platform/safe-fs"],
  ["npm", "@poe-code/safe-fs"],
  ["bun", "@poe-platform/safe-fs"],
  ["bun", "@poe-code/safe-fs"]
])("rejects an unused nested %s SafeFS runtime named %s", async (installer, name) => {
  const execute = execFileSync.getMockImplementation()!;
  let nested = "";
  let consumer = "";
  execFileSync.mockImplementation((command, args, options) => {
    const result = execute(command, args, options);
    if (command === installer && args[0] === "install") {
      consumer = options.cwd;
      nested = path.join(consumer, "node_modules/terminal-pilot/node_modules/agent-skill-config/node_modules/@poe-code/safe-fs");
      vol.fromJSON({ [path.join(nested, "package.json")]: JSON.stringify({ name, version: "1.0.0" }) });
    }
    return result;
  });
  await expect(import("./smoke-test.js")).rejects.toThrow("Duplicate SafeFS runtime:");
  expect(nested).not.toBe("");
  expect(consumerDirs).not.toContain(consumer);
  expect(vol.existsSync(consumer)).toBe(false);
});

it("accepts an installed store linked to the same canonical SafeFS runtime", async () => {
  const execute = execFileSync.getMockImplementation()!;
  execFileSync.mockImplementation((command, args, options) => {
    const result = execute(command, args, options);
    if (args[0] === "install") {
      const modules = path.join(options.cwd, "node_modules");
      const canonical = path.join(modules, "@poe-platform/safe-fs");
      const stored = path.join(modules, ".bun/safe-fs/node_modules/@poe-platform/safe-fs");
      vol.mkdirSync(path.dirname(stored), { recursive: true });
      vol.renameSync(canonical, stored);
      vol.symlinkSync(stored, canonical);
    }
    return result;
  });
  await expect(import("./smoke-test.js")).resolves.toBeDefined();
  expect(consumerDirs).toHaveLength(2);
});

it("checks the MCP artifact with its published TerminalPilot dependency and public commands", async () => {
  const tarball = path.join(root, "out", "terminal-pilot-mcp.tgz");
  process.argv.push("--tarball", tarball);
  const execute = execFileSync.getMockImplementation()!;
  execFileSync.mockImplementation((command, args, options) => {
    if (command === "tar") return JSON.stringify({
      name: "terminal-pilot-mcp", bin: { "terminal-pilot-mcp": "dist/cli.js" },
      dependencies: { toolcraft: "^1.0.0", "terminal-pilot": "1.0.5" },
      peerDependencies: { "@poe-platform/safe-fs": "^1.0.43" }
    });
    if (args[0] === "install") {
      const manifest = JSON.parse(String(vol.readFileSync(path.join(options.cwd, "package.json"))));
      expect(manifest.dependencies["terminal-pilot-mcp"]).toBe("file:" + tarball);
      expect(manifest.dependencies["terminal-pilot"]).toBe("1.0.5");
      expect(manifest).not.toHaveProperty("overrides");
    }
    if (args.includes("-p")) {
      const fixture = vol.readFileSync(path.join(options.cwd, "fuse-consumer.mts"), "utf8");
      expect(fixture).toContain('from "terminal-pilot-mcp"');
      expect(fixture).toContain("export const group = createTerminalPilotMCPGroup()");
      const consumer = vol.readFileSync(path.join(options.cwd, "declaration-consumer.mts"), "utf8");
      expect(consumer).toContain('import { group } from "./types/fuse-consumer.mjs"');
      expect(consumer).toContain('defineGroup({ name: "mcp", children: [group] })');
    }
    return execute(command, args, options);
  });
  await import("./smoke-test.js");
  for (const directory of consumerDirs) {
    expect(execFileSync).toHaveBeenCalledWith(process.execPath, expect.arrayContaining([
      path.join(directory, "node_modules/terminal-pilot-mcp/dist/cli.js"), "--help"
    ]), expect.objectContaining({ cwd: directory }));
  }
});

afterEach(() => {
  process.argv = originalArguments;
  vi.unstubAllEnvs();
  vol.reset();
});

it("preserves npm's node-gyp executable for native Bun install scripts", async () => {
  const nodeGyp = "/npm/node_modules/node-gyp/bin/node-gyp.js";
  vi.stubEnv("npm_config_node_gyp", nodeGyp);
  const execute = execFileSync.getMockImplementation()!;
  execFileSync.mockImplementation((command, args, options) => {
    if (command === "bun" && args[0] === "install") {
      expect(options.env.npm_config_node_gyp).toBe(nodeGyp);
    }
    return execute(command, args, options);
  });
  await import("./smoke-test.js");
});

it("checks isolated npm and Bun consumers without touching the global installation", async () => {
  await import("./smoke-test.js");
  expect(execFileSync.mock.calls.some(([, args]) => args.includes("-g"))).toBe(false);
  expect(consumerDirs.map(directory => path.basename(directory))).toEqual(["npm", "bun"]);
  for (const directory of consumerDirs) {
    expect(execFileSync).toHaveBeenCalledWith(process.execPath, expect.arrayContaining([
      "--permission", "--allow-fs-read=" + directory, path.join(directory, "fuse-consumer.mjs")
    ]), expect.objectContaining({ cwd: directory }));
    expect(execFileSync).toHaveBeenCalledWith("bun", [path.join(directory, "fuse-consumer.mjs")], expect.objectContaining({ cwd: directory }));
    expect(vol.existsSync(directory)).toBe(false);
  }
});

it.each(["install", "types", "Node", "Bun"])("propagates %s failures and cleans the consumer", async stage => {
  const failure = new Error(stage + " failure");
  const execute = execFileSync.getMockImplementation()!;
  let consumer = "";
  execFileSync.mockImplementation((command, args, options) => {
    if ((stage === "install" && args[0] === "install") ||
        (stage === "types" && args.includes("-p")) ||
        (stage === "Node" && command === process.execPath && args.at(-1).endsWith("fuse-consumer.mjs")) ||
        (stage === "Bun" && command === "bun" && args[0].endsWith("fuse-consumer.mjs"))) {
      consumer = options.cwd;
      throw failure;
    }
    return execute(command, args, options);
  });
  await expect(import("./smoke-test.js")).rejects.toBe(failure);
  expect(consumer).not.toBe("");
  expect(vol.existsSync(consumer)).toBe(false);
});

it("uses the inspected artifact's peers and anonymous public registry installs", async () => {
  const tarball = path.join(root, "out", "published terminal-pilot.tgz");
  vol.fromJSON({ [tarball]: "original tarball" });
  process.argv.push("--tarball", tarball);
  const execute = execFileSync.getMockImplementation()!;
  execFileSync.mockImplementation((command, args, options) => {
    if (args[0] === "install") {
      const manifest = JSON.parse(String(vol.readFileSync(path.join(options.cwd, "package.json"))));
      expect(manifest.dependencies["@poe-platform/safe-fs"]).toBe("^1.0.43");
      expect(manifest.dependencies["terminal-pilot"]).toBe("file:" + tarball);
      expect(options.env).not.toHaveProperty("NODE_AUTH_TOKEN");
      expect(options.env).not.toHaveProperty("GH_PACKAGES_TOKEN");
      expect(options.env.NPM_CONFIG_REGISTRY).toBe("https://registry.npmjs.org/");
    }
    if (args.includes("-p")) {
      const config = JSON.parse(String(vol.readFileSync(path.join(options.cwd, "tsconfig.json"))));
      expect(config.compilerOptions.strict).toBe(true);
      expect(config.compilerOptions.skipLibCheck).not.toBe(true);
    }
    return execute(command, args, options);
  });
  await import("./smoke-test.js");
  expect(execFileSync.mock.calls.some(([, args]) => args[0] === "pack")).toBe(false);
  for (const installer of ["npm", "bun"]) {
    const calls = execFileSync.mock.calls.filter(([command, args]) => command === installer && ["install", "ci"].includes(args[0]));
    expect(calls).toHaveLength(1);
    const [, args, execution] = calls[0]!;
    expect(args).toEqual(installer === "npm"
      ? ["install", "--no-audit", "--no-fund"] : ["install", "--no-cache"]);
    expect(execution.env.NPM_CONFIG_CACHE).toBe(path.join(execution.cwd, "fresh-cache"));
  }
  expect(vol.readFileSync(tarball, "utf8")).toBe("original tarball");
});

it("checks emitted installer declarations in both installed dependency trees", async () => {
  const execute = execFileSync.getMockImplementation()!;
  execFileSync.mockImplementation((command, args, options) => {
    if (args.at(-1) === "tsconfig.json") {
      const config = JSON.parse(String(vol.readFileSync(path.join(options.cwd, "tsconfig.json"))));
      expect(config.compilerOptions).toMatchObject({ declaration: true, declarationDir: "types" });
    }
    if (args.at(-1) === "tsconfig.declarations.json") {
      const config = JSON.parse(String(vol.readFileSync(path.join(options.cwd, "tsconfig.declarations.json"))));
      expect(config.compilerOptions).toMatchObject({ strict: true, noEmit: true });
      expect(config.compilerOptions.skipLibCheck).not.toBe(true);
      const consumer = String(vol.readFileSync(path.join(options.cwd, config.files[0])));
      expect(consumer).toContain('from "./types/fuse-consumer.mjs"');
      expect(consumer).toContain('from "@poe-platform/safe-fs/core"');
      expect(args).toContain("--allow-fs-read=" + options.cwd);
      expect(args.some((arg: string) => arg.startsWith("--allow-fs-write"))).toBe(false);
    }
    return execute(command, args, options);
  });
  await import("./smoke-test.js");
  expect(execFileSync.mock.calls.filter(([, args]) => args.at(-1) === "tsconfig.declarations.json"))
    .toHaveLength(2);
});

it.each([
  ["npm", "tsconfig.json"], ["npm", "tsconfig.declarations.json"],
  ["bun", "tsconfig.json"], ["bun", "tsconfig.declarations.json"]
])("rejects %s compiler failures in %s", async (installer, config) => {
  const failure = new Error("installer declarations are incompatible with public SafeFS");
  const execute = execFileSync.getMockImplementation()!;
  let consumer = "";
  execFileSync.mockImplementation((command, args, options) => {
    if (args.at(-1) === config && path.basename(options.cwd) === installer) {
      consumer = options.cwd;
      throw failure;
    }
    return execute(command, args, options);
  });
  await expect(import("./smoke-test.js")).rejects.toBe(failure);
  expect(consumer).not.toBe("");
  expect(vol.existsSync(consumer)).toBe(false);
  expect(execFileSync.mock.calls.some(([, args, options]) =>
    options?.cwd === consumer && args.at(-1).endsWith("fuse-consumer.mjs"))).toBe(false);
});
