import { fileURLToPath } from "node:url";
import { createFsFromVolume, Volume } from "memfs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const compiler = vi.hoisted(() => vi.fn());
const stage = vi.hoisted(() => vi.fn());
const browserBuild = vi.hoisted(() => vi.fn());
const publishedBrowserBuild = vi.hoisted(() => vi.fn());
const manifest = vi.hoisted(() => ({ devDependencies: {} as Record<string, string> }));
vi.mock("node:fs", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, readFileSync: (...args: Parameters<typeof actual.readFileSync>) =>
    String(args[0]).endsWith("/packages/safe-bash/package.json") ? JSON.stringify(manifest) : actual.readFileSync(...args) };
});
vi.mock("../packages/safe-bash/scripts/build-browser-entries.mjs", async () => {
  await publishedBrowserBuild();
  return {};
});
const lifecycleURL = new URL("../packages/safe-bash/scripts/build-optional-cli.mjs", import.meta.url).href;
vi.mock("../packages/safe-bash/scripts/build.mjs", async importOriginal => ({
  ...await importOriginal<typeof import("../packages/safe-bash/scripts/build.mjs")>(),
  buildPackage: compiler,
}));
vi.mock("../packages/safe-bash/scripts/build-optional.mjs", () => ({ buildOptionalPackage: stage }));
vi.mock("./bundle-safe-bash.mjs", () => ({ buildBrowserShellOutputs: browserBuild }));
const { buildOptionalPackage } = await vi.importActual<{ buildOptionalPackage: (options: unknown) => Promise<unknown> }>("../packages/safe-bash/scripts/build-optional.mjs");

describe("optional distribution production lifecycle", () => {
  let argv: string[];
  let exitCode: typeof process.exitCode;

  beforeEach(() => {
    argv = process.argv;
    exitCode = process.exitCode;
    process.argv = [process.execPath, fileURLToPath(new URL("../packages/safe-bash/scripts/build-optional-cli.mjs", import.meta.url))];
    process.exitCode = undefined;
    vi.resetModules();
    compiler.mockReset();
    stage.mockReset();
    browserBuild.mockReset();
    publishedBrowserBuild.mockReset();
    manifest.devDependencies = {};
  });

  afterEach(() => {
    process.argv = argv;
    process.exitCode = exitCode;
    vi.restoreAllMocks();
  });

  it("passes the actual compiler identity and module-relative checkout root to the stage", async () => {
    stage.mockResolvedValue({ status: 0 });
    await import(lifecycleURL);
    expect(stage).toHaveBeenCalledExactlyOnceWith({
      rootDir: fileURLToPath(new URL("..", import.meta.url)),
      compile: compiler
    });
    expect(compiler).not.toHaveBeenCalled();
    expect(browserBuild).toHaveBeenCalledExactlyOnceWith(fileURLToPath(new URL("..", import.meta.url)));
    expect(process.exitCode).toBe(0);
  });

  it("builds published browser entrypoints without loading the workspace bundler", async () => {
    manifest.devDependencies["safe-bash-contracts"] = "npm:@poe-platform/safe-bash-contracts@0.0.2";
    stage.mockResolvedValue({ status: 0 });
    await import(lifecycleURL);
    expect(publishedBrowserBuild).toHaveBeenCalledOnce();
    expect(browserBuild).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(0);
  });

  it("does not claim success when the stage returns a failing status", async () => {
    stage.mockResolvedValue({ status: 2 });
    await import(lifecycleURL);
    expect(stage).toHaveBeenCalledTimes(1);
    expect(browserBuild).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(2);
  });

  it("reports browser build failure without claiming publication success", async () => {
    const reason = new Error("browser build failed");
    stage.mockResolvedValue({ status: 0 });
    browserBuild.mockRejectedValue(reason);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await import(lifecycleURL);
    expect(stage).toHaveBeenCalledTimes(1);
    expect(browserBuild).toHaveBeenCalledTimes(1);
    expect(process.exitCode).toBe(1);
    expect(error).toHaveBeenCalledExactlyOnceWith(reason);
  });

  it("refuses caller options before compilation or materialization", async () => {
    process.argv.push("--project", "other.json");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await import(lifecycleURL);
    expect(stage).not.toHaveBeenCalled();
    expect(browserBuild).not.toHaveBeenCalled();
    expect(compiler).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    expect(error).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: "Optional workspace build accepts no arguments" }));
  });

  for (const reason of [undefined, null, false, 0, "", new Error("compiler failure")]) {
    it(`reports the exact rejected stage reason ${String(reason)} without retrying`, async () => {
      stage.mockRejectedValue(reason);
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      await import(lifecycleURL);
      expect(stage).toHaveBeenCalledTimes(1);
      expect(browserBuild).not.toHaveBeenCalled();
      expect(compiler).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(1);
      expect(error).toHaveBeenCalledExactlyOnceWith(reason);
    });
  }

  it("admits the private checkout manifest without unpublished public install dependencies", async () => {
    const root = "/repo";
    const core = root + "/packages/safe-bash";
    const fileSystem = createFsFromVolume(Volume.fromJSON({
      [root + "/packages/safe-fs/package.json"]: JSON.stringify({ exports: {} }),
      [core + "/package.json"]: JSON.stringify({ version: "0.0.0", devDependencies: { "@poe-code/safe-fs": "*" }, files: ["dist", "!dist/optional.js", "!dist/optional.d.ts"] }),
      [core + "/tsconfig.optional.json"]: JSON.stringify({ compilerOptions: { rootDir: "src", outDir: "dist", declaration: true }, files: ["src/optional.ts"] }),
      [core + "/src/optional.ts"]: "export {};\n"
    }));
    const reachedCompiler = new Error("fresh compiler admitted");
    const compile = vi.fn(async () => { throw reachedCompiler; });
    await expect(buildOptionalPackage({ rootDir: root, compile, fileSystem })).rejects.toBe(reachedCompiler);
    expect(compile).toHaveBeenCalledExactlyOnceWith({ root: core, profile: "optional", fileSystem });
    expect(fileSystem.existsSync(core + "/dist/opt-in/optional.js")).toBe(false);
  });
});
