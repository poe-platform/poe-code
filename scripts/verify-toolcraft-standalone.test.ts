import path from "node:path";
import { vol } from "memfs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { execFileSync, runNpm } = vi.hoisted(() => ({
  execFileSync: vi.fn(), runNpm: vi.fn()
}));
vi.mock("node:child_process", () => ({ execFileSync }));
vi.mock("node:fs", async () => (await import("memfs")).fs);
vi.mock("./npm-command.mjs", () => ({ runNpm }));

const root = path.resolve(import.meta.dirname, "..");
const originalArguments = process.argv;
const installedIdentity = "@poe-platform/toolcraft-schema";
const installReached = new Error("artifact validation passed; consumer installation starts");
let bundledName: string;
let compositionName: string;
let compositionVersions: string[];

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  process.argv = [process.execPath, "scripts/verify-toolcraft-standalone.mjs"];
  vol.reset();
  vol.fromJSON({
    [path.join(root, "package.json")]: JSON.stringify({ workspaces: ["packages/toolcraft"], devDependencies: {
      typescript: "https://registry.npmjs.org/@typescript/typescript6/-/typescript6-6.0.2.tgz"
    } }),
    [path.join(root, "node_modules/@types/node/package.json")]: JSON.stringify({ version: "25.2.2" }),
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
      name: path.basename(args[1], ".tgz"), version: "1.0.0", license: "MIT",
      toolcraftComposition: "./composition.json"
    });
  });
});

afterEach(() => { process.argv = originalArguments; vol.reset(); vi.unstubAllEnvs(); });

function allowConsumers() {
  const pack = runNpm.getMockImplementation()!;
  runNpm.mockImplementation((args: string[], options: { cwd: string }) => {
    if (args[0] === "pack") return pack(args);
    if (args[0] === "ci") {
      vol.writeFileSync(path.join(options.cwd, "package-lock.json"), '{"packages":{}}');
      vol.mkdirSync(path.join(options.cwd, "node_modules"), { recursive: true });
    }
    return "";
  });
  const inspect = execFileSync.getMockImplementation()!;
  execFileSync.mockImplementation((command: string, args: string[], options: { cwd: string }) => {
    if (command === "tar") return inspect(command, args);
    if (args.includes("--frozen-lockfile")) vol.mkdirSync(path.join(options.cwd, "node_modules"), { recursive: true });
    if (args.includes("--output")) vol.fromJSON({
      "src/generated/index.ts": 'import { defineCommand } from "toolcraft";',
      "src/generated/pets/list.ts": 'import { createOpenApiClient } from "toolcraft-openapi";'
    }, options.cwd);
    return "";
  });
}

it.each([
  ["npm", "@poe-platform/safe-fs"],
  ["npm", "@poe-code/safe-fs"],
  ["bun", "@poe-platform/safe-fs"],
  ["bun", "@poe-code/safe-fs"],
  ["optional", "@poe-platform/safe-fs"]
])("rejects a duplicate %s cohort runtime named %s before executing consumers", async (installer, name) => {
  allowConsumers();
  let consumer = "";
  const inject = (cwd: string) => {
    consumer = cwd;
    vol.fromJSON({
      [path.join(cwd, "node_modules/@poe-platform/safe-fs/package.json")]: JSON.stringify({ name: "@poe-platform/safe-fs" }),
      [path.join(cwd, "node_modules/toolcraft-openapi/dist/node_modules/foreign-fs/package.json")]: JSON.stringify({ name })
    });
  };
  const install = runNpm.getMockImplementation()!;
  runNpm.mockImplementation((args, options) => {
    const result = install(args, options);
    if (args[0] === "ci" && (installer === "npm" ||
        installer === "optional" && path.basename(options.cwd).startsWith("toolcraft-optional-consumer-"))) inject(options.cwd);
    return result;
  });
  const execute = execFileSync.getMockImplementation()!;
  execFileSync.mockImplementation((command, args, options) => {
    const result = execute(command, args, options);
    if (installer === "bun" && args.includes("--frozen-lockfile")) inject(options.cwd);
    return result;
  });
  await expect(import("./verify-toolcraft-standalone.mjs")).rejects.toThrow("Duplicate SafeFS runtime:");
  expect(consumer).not.toBe("");
  expect(execFileSync.mock.calls.some(([command, args, options]) =>
    options?.cwd === consumer && (command === process.execPath || command === "bun" && args[0] !== "install"))).toBe(false);
  expect(vol.existsSync(consumer)).toBe(false);
});

it("accepts canonical SafeFS package-store links and schema consumers without SafeFS", async () => {
  allowConsumers();
  const installed: string[] = [];
  const linkCanonical = (cwd: string) => {
    if (cwd.endsWith("-schema")) return;
    installed.push(cwd);
    const modules = path.join(cwd, "node_modules");
    const stored = path.join(modules, ".bun/safe-fs/node_modules/@poe-platform/safe-fs");
    vol.fromJSON({ [path.join(stored, "package.json")]: JSON.stringify({ name: "@poe-platform/safe-fs" }) });
    vol.mkdirSync(path.join(modules, "@poe-platform"));
    vol.symlinkSync(stored, path.join(modules, "@poe-platform/safe-fs"));
  };
  const install = runNpm.getMockImplementation()!;
  runNpm.mockImplementation((args, options) => {
    const result = install(args, options);
    if (args[0] === "ci") linkCanonical(options.cwd);
    return result;
  });
  const execute = execFileSync.getMockImplementation()!;
  execFileSync.mockImplementation((command, args, options) => {
    const result = execute(command, args, options);
    if (args.includes("--frozen-lockfile")) linkCanonical(options.cwd);
    return result;
  });
  await expect(import("./verify-toolcraft-standalone.mjs")).resolves.toBeDefined();
  expect(installed).toHaveLength(3);
  expect(installed.every(cwd => !vol.existsSync(cwd))).toBe(true);
});

it("qualifies anonymous npm and Bun lockfile installs with fresh caches", async () => {
  allowConsumers();
  vi.stubEnv("GH_PACKAGES_TOKEN", "fixture-credential");
  vi.stubEnv("NODE_AUTH_TOKEN", "fixture-credential");
  vi.stubEnv("NPM_CONFIG_REGISTRY", "https://private.invalid/");
  await import("./verify-toolcraft-standalone.mjs");
  const npmCalls = runNpm.mock.calls.filter(([args]) => args[0] !== "pack");
  expect(npmCalls.filter(([args]) => args.includes("--package-lock-only"))).toHaveLength(3);
  expect(npmCalls.filter(([args]) => args[0] === "ci")).toHaveLength(3);
  for (const [args, options] of npmCalls) {
    expect(options.env.NPM_CONFIG_REGISTRY).toBe("https://registry.npmjs.org/");
    expect(options.env).not.toHaveProperty("GH_PACKAGES_TOKEN");
    expect(options.env).not.toHaveProperty("NODE_AUTH_TOKEN");
    if (args[0] === "ci") expect(args).toContain(path.join(options.cwd, "fresh-cache"));
  }
  const bunCalls = execFileSync.mock.calls.filter(([command, args]) => command === "bun" && args[0] === "install");
  expect(bunCalls.map(([, args]) => args)).toEqual([
    ["install", "--lockfile-only", "--no-cache"],
    ["install", "--frozen-lockfile", "--no-cache"],
    ["install", "--lockfile-only", "--no-cache"],
    ["install", "--frozen-lockfile", "--no-cache"]
  ]);
  for (const [, , options] of bunCalls) {
    expect(options.env.NPM_CONFIG_REGISTRY).toBe("https://registry.npmjs.org/");
    expect(options.env).not.toHaveProperty("GH_PACKAGES_TOKEN");
  }
  expect(execFileSync.mock.calls.filter(([, args]) => args.includes("-p"))).toHaveLength(2);
});

it("installs the supplied schema archive independently of the OpenAPI consumer", async () => {
  allowConsumers();
  process.argv.push("--tarball", "/download/toolcraft.tgz", "--tarball", "/download/toolcraft-schema.tgz",
    "--tarball", "/download/toolcraft-openapi.tgz");
  const manifests = new Map<string, Record<string, unknown>>();
  const install = runNpm.getMockImplementation()!;
  runNpm.mockImplementation((args, options) => {
    if (args[0] === "ci") manifests.set(options.cwd, JSON.parse(String(vol.readFileSync(path.join(options.cwd, "package.json")))));
    return install(args, options);
  });
  const execute = execFileSync.getMockImplementation()!;
  execFileSync.mockImplementation((command, args, options) => {
    if (command === "bun" && args.includes("--frozen-lockfile")) {
      manifests.set(options.cwd, JSON.parse(String(vol.readFileSync(path.join(options.cwd, "package.json")))));
    }
    return execute(command, args, options);
  });
  await import("./verify-toolcraft-standalone.mjs");
  for (const installer of ["npm", "bun"]) {
    const schema = [...manifests].find(([directory]) => directory.endsWith(`/${installer}-schema`));
    expect(schema).toBeDefined();
    const [directory, manifest] = schema!;
    expect(manifest.dependencies).toEqual({ "toolcraft-schema": "file:/download/toolcraft-schema.tgz" });
    expect(execFileSync).toHaveBeenCalledWith(process.execPath,
      expect.arrayContaining(["--permission", "--allow-fs-read=" + directory,
        path.join(directory, "node_modules/typescript/bin/tsc6"), "--strict"]),
      expect.objectContaining({ cwd: directory }));
    for (const runtime of [process.execPath, "bun"]) {
      expect(execFileSync).toHaveBeenCalledWith(runtime,
        expect.arrayContaining([path.join(directory, "schema-consumer.mjs")]), expect.objectContaining({ cwd: directory }));
    }
    const generated = [...manifests].find(([directory]) => directory.endsWith(`/${installer}`))!;
    expect(generated[1].dependencies).not.toHaveProperty("toolcraft-schema");
    expect(vol.existsSync(directory)).toBe(false);
  }
});

it.each(["types", "node", "bun"])("rejects schema %s failures and cleans its consumer", async phase => {
  allowConsumers();
  const execute = execFileSync.getMockImplementation()!;
  const failure = new Error("broken published schema " + phase);
  let consumer = "";
  execFileSync.mockImplementation((command, args, options) => {
    if (options?.cwd?.endsWith("-schema") && (
      phase === "types" && args.some(arg => arg.endsWith("typescript/bin/tsc6")) ||
      phase === "node" && command === process.execPath && args.some(arg => arg.endsWith("schema-consumer.mjs")) ||
      phase === "bun" && command === "bun" && args.some(arg => arg.endsWith("schema-consumer.mjs"))
    )) {
      consumer = options.cwd;
      throw failure;
    }
    return execute(command, args, options);
  });
  await expect(import("./verify-toolcraft-standalone.mjs")).rejects.toBe(failure);
  expect(consumer).not.toBe("");
  expect(vol.existsSync(consumer)).toBe(false);
});

it("fails and cleans consumers when Bun cannot import a public entrypoint", async () => {
  allowConsumers();
  const execute = execFileSync.getMockImplementation()!;
  const failure = new Error("Bun public import failed");
  let consumer = "";
  execFileSync.mockImplementation((command, args, options) => {
    if (command === "bun" && args.includes("--eval")) {
      consumer = options.cwd;
      throw failure;
    }
    return execute(command, args, options);
  });
  await expect(import("./verify-toolcraft-standalone.mjs")).rejects.toBe(failure);
  expect(consumer).not.toBe("");
  expect(vol.existsSync(consumer)).toBe(false);
});

it("inspects existing cohort archives without repacking", async () => {
  process.argv.push("--tarball", "/download/toolcraft.tgz", "--tarball", "/download/toolcraft-schema.tgz",
    "--tarball", "/download/toolcraft-openapi.tgz");
  const inspect = execFileSync.getMockImplementation()!;
  execFileSync.mockImplementation((command, args) => {
    const result = inspect(command, args);
    if (args[0] === "-xOzf" && args[2] === "package/package.json") {
      return JSON.stringify({ ...JSON.parse(result), name: path.basename(args[1], ".tgz") });
    }
    return result;
  });
  await expect(import("./verify-toolcraft-standalone.mjs")).rejects.toBe(installReached);
  expect(runNpm.mock.calls.some(([args]) => args[0] === "pack")).toBe(false);
  expect(execFileSync).toHaveBeenCalledWith("tar", ["-tzf", "/download/toolcraft-openapi.tgz"], { encoding: "utf8" });
});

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

it("checks installed declarations with a consumer-owned compiler and no checkout access", async () => {
  const compileFailure = new Error("invalid installed declaration");
  allowConsumers();
  const inspect = execFileSync.getMockImplementation()!;
  let consumer = "";
  let manifest;
  let config;
  execFileSync.mockImplementation((command: string, args: string[], options: { cwd: string }) => {
    if (command === "tar") return inspect(command, args);
    if (args.includes("--output")) {
      vol.fromJSON({
        "src/generated/index.ts": 'import { defineCommand } from "toolcraft";',
        "src/generated/pets/list.ts": 'import { createOpenApiClient } from "toolcraft-openapi";'
      }, options.cwd);
    }
    if (args.includes("-p")) {
      consumer = options.cwd;
      manifest = JSON.parse(String(vol.readFileSync(path.join(consumer, "package.json"))));
      config = JSON.parse(String(vol.readFileSync(path.join(consumer, "tsconfig.json"))));
      throw compileFailure;
    }
    return "";
  });
  await expect(import("./verify-toolcraft-standalone.mjs")).rejects.toBe(compileFailure);
  expect(config.compilerOptions).toMatchObject({ strict: true, types: ["node"] });
  expect(config.compilerOptions.skipLibCheck).not.toBe(true);
  expect(manifest.devDependencies).toEqual({
    typescript: "https://registry.npmjs.org/@typescript/typescript6/-/typescript6-6.0.2.tgz",
    "@types/node": "https://registry.npmjs.org/@types/node/-/node-25.2.2.tgz"
  });
  expect(execFileSync).toHaveBeenCalledWith(process.execPath, [
    "--permission", "--allow-fs-read=" + consumer,
    path.join(consumer, "node_modules/typescript/bin/tsc6"), "-p", "tsconfig.json"
  ], { cwd: consumer, stdio: "inherit" });
  expect(vol.existsSync(consumer)).toBe(false);
});
