import path from "node:path";
import { vol } from "memfs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { execFileSync, runNpm } = vi.hoisted(() => ({ execFileSync: vi.fn(), runNpm: vi.fn() }));
vi.mock("node:child_process", () => ({ execFileSync }));
vi.mock("node:fs", async () => (await import("memfs")).fs);
vi.mock("./npm-command.mjs", () => ({ runNpm }));

const root = path.resolve(import.meta.dirname, "..");
const originalArguments = process.argv;
const compiles: { cwd: string; config: any; manifest: any }[] = [];

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vol.reset();
  vol.fromJSON({
    [path.join(root, "package.json")]: JSON.stringify({ devDependencies: { typescript: "typescript-tarball" } }),
    [path.join(root, "node_modules/@types/node/package.json")]: JSON.stringify({ version: "25.2.2" })
  });
  process.argv = [process.execPath, "scripts/verify-toolcraft-published-sdk-types.mjs"];
  compiles.length = 0;
  runNpm.mockImplementation((args: string[]) => args[0] === "pack"
    ? JSON.stringify([{ filename: path.basename(args[1]) + ".tgz" }]) : "");
  execFileSync.mockImplementation((command: string, args: string[], options: { cwd: string }) => {
    if (command === "tar") return JSON.stringify({ peerDependencies: { "@poe-platform/safe-fs": "^1.0.43" } });
    if (args.includes("-p")) {
      const config = JSON.parse(String(vol.readFileSync(path.join(options.cwd, args[args.indexOf("-p") + 1]))));
      compiles.push({ cwd: options.cwd, config,
        manifest: JSON.parse(String(vol.readFileSync(path.join(options.cwd, "package.json")))) });
      if (config.compilerOptions.outDir) {
        const output = path.join(options.cwd, config.compilerOptions.outDir);
        vol.mkdirSync(output, { recursive: true });
        vol.writeFileSync(path.join(output, config.include[0] === "src" ? "index.d.ts" : "consumer-declaration.d.ts"), "files: number");
      }
    }
    return "";
  });
});

afterEach(() => { process.argv = originalArguments; vol.reset(); });

it("compiles installed producer and consumer declarations without checkout access", async () => {
  await import("./verify-toolcraft-published-sdk-types.mjs");
  expect(compiles.length).toBeGreaterThan(0);
  for (const { cwd, config, manifest } of compiles) {
    expect(config.compilerOptions).not.toHaveProperty("typeRoots");
    expect(config.compilerOptions.skipLibCheck).not.toBe(true);
    expect(manifest.devDependencies).toEqual({
      typescript: "typescript-tarball",
      "@types/node": "https://registry.npmjs.org/@types/node/-/node-25.2.2.tgz"
    });
    expect(execFileSync).toHaveBeenCalledWith(process.execPath, expect.arrayContaining([
      "--permission", "--allow-fs-read=" + cwd, "--allow-fs-write=" + cwd,
      path.join(cwd, "node_modules/typescript/bin/tsc6")
    ]), expect.objectContaining({ cwd }));
    expect(vol.existsSync(cwd)).toBe(false);
  }
});

it("checks both installers with anonymous fresh locks and installs", async () => {
  await import("./verify-toolcraft-published-sdk-types.mjs");
  for (const installer of ["npm", "bun"]) {
    const calls = execFileSync.mock.calls.filter(([command, args]) => command === installer && ["install", "ci"].includes(args[0]));
    expect(calls.length).toBe(4);
    for (const [, args, options] of calls) {
      expect(args.some((argument: string) => ["--package-lock-only", "ci", "--lockfile-only", "--frozen-lockfile"].includes(argument))).toBe(true);
      expect(options.env.NPM_CONFIG_REGISTRY).toBe("https://registry.npmjs.org/");
      expect(options.env).not.toHaveProperty("NODE_AUTH_TOKEN");
      expect(options.env).not.toHaveProperty("GH_PACKAGES_TOKEN");
    }
  }
});

it.each(["node", "bun"])("rejects the installed SDK consumer when its %s runtime fails", async runtime => {
  const failure = new Error("FUSE interoperability failed");
  const execute = execFileSync.getMockImplementation()!;
  let consumer = "";
  execFileSync.mockImplementation((command, args, options) => {
    if (command === (runtime === "node" ? process.execPath : "bun") && args.some((arg: string) => arg.endsWith("/consumer.js"))) {
      consumer = options.cwd;
      throw failure;
    }
    return execute(command, args, options);
  });
  await expect(import("./verify-toolcraft-published-sdk-types.mjs")).rejects.toBe(failure);
  expect(vol.existsSync(consumer)).toBe(false);
});


it("checks an existing tarball without rebuilding Toolcraft and uses its peer requirements", async () => {
  process.argv.push("--tarball", "/download/toolcraft.tgz");
  await import("./verify-toolcraft-published-sdk-types.mjs");
  expect(runNpm.mock.calls.every(([args]) => args[1].endsWith("/producer"))).toBe(true);
  expect(execFileSync).toHaveBeenCalledWith("tar", ["-xOzf", "/download/toolcraft.tgz", "package/package.json"], { encoding: "utf8" });
  for (const { manifest } of compiles) {
    expect(manifest.dependencies).toMatchObject({
      toolcraft: "file:/download/toolcraft.tgz", "@poe-platform/safe-fs": "^1.0.43"
    });
  }
});

it.each(["npm", "bun", "compiler"])("propagates %s failure and cleans its consumers", async failureStage => {
  const failure = new Error("installed consumer failed");
  const execute = execFileSync.getMockImplementation()!;
  let cwd = "";
  execFileSync.mockImplementation((command, args, options) => {
    if (command === failureStage || (failureStage === "compiler" && args.includes("-p"))) {
      cwd = options.cwd;
      throw failure;
    }
    return execute(command, args, options);
  });
  await expect(import("./verify-toolcraft-published-sdk-types.mjs")).rejects.toBe(failure);
  expect(cwd).not.toBe("");
  expect(vol.existsSync(cwd)).toBe(false);
});
