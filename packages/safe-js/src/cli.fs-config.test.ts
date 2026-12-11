import { createFs, seedFiles } from "../test/native-files.js";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-platform/safe-fs/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSink } from "../test/sinks.js";

const sdk = vi.hoisted(() => ({
  parseFsConfig: vi.fn(),
  resolveFsConfig: vi.fn(),
  makeFsModule: vi.fn(),
  readFile: vi.fn(),
  createNodeFileSystemAdapterRegistry: vi.fn(),
  openRealFuseFileSystem: vi.fn(),
  destroy: vi.fn(),
  configuredDestroy: vi.fn()
}));

vi.mock("@poe-platform/safe-fs/core", async importOriginal => {
  const core = await importOriginal<typeof import("@poe-platform/safe-fs/core")>();
  return { ...core, readFuseFile: vi.fn(core.readFuseFile), statFusePath: vi.fn(core.statFusePath), writeFuseFile: vi.fn(core.writeFuseFile) };
});

vi.mock("./modules/fs.js", () => ({ makeFsModule: sdk.makeFsModule }));

vi.mock("./modules/fs-config.js", () => ({
  parseFsConfig: sdk.parseFsConfig,
  resolveFsConfig: sdk.resolveFsConfig
}));

vi.mock("@poe-platform/safe-fs", () => ({
  createNodeFileSystemAdapterRegistry: sdk.createNodeFileSystemAdapterRegistry,
  openRealFuseFileSystem: sdk.openRealFuseFileSystem
}));

const { runCli } = await import("./cli.js");

const adapter = Object.freeze({ identity: "SDK-owned adapter", destroy: sdk.configuredDestroy });
const scriptPath = "/repo/scripts/script.ajs";
const configPath = "/repo/config/filesystem.json";
const memoryConfig = { adapter: { type: "memory", options: {} } };

let sourceFs: Awaited<ReturnType<typeof createFs>>;

function createInvocation() {
  return { cwd: "/repo", stdout: createSink(), stderr: createSink(), adapter: sourceFs };
}

describe("SafeJS CLI filesystem configuration", () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    sourceFs = await createFs({
      [scriptPath]:
        'import { readFile } from "fs";\nreturn await readFile("marker.txt", "utf8");\n',
      [configPath]: JSON.stringify(memoryConfig)
    });
    sdk.openRealFuseFileSystem.mockResolvedValue({ ...sourceFs, destroy: sdk.destroy });
    sdk.parseFsConfig.mockImplementation(JSON.parse);
    sdk.resolveFsConfig.mockResolvedValue({ adapter });
    sdk.readFile.mockResolvedValue("from configured filesystem");
    sdk.makeFsModule.mockReturnValue({ readFile: sdk.readFile });
  });

  afterEach(() => {
    expect(sdk.createNodeFileSystemAdapterRegistry).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("preserves a script failure when its owned filesystem also fails to close", async () => {
    const invocation = createInvocation();
    sdk.readFile.mockRejectedValue(new Error("primary script failure"));
    sdk.destroy.mockRejectedValue(new Error("secondary cleanup failure"));
    expect(await runCli(["--fs", "scripts/script.ajs"], { ...invocation, adapter: undefined })).not.toBe(0);
    expect(invocation.stderr.output()).toContain("primary script failure");
    expect(invocation.stderr.output()).not.toContain("secondary cleanup failure");
    expect(sdk.destroy).toHaveBeenCalledOnce();
  });

  it.each(["success", "script", "validation"])("releases the configured adapter after %s", async outcome => {
    const invocation = createInvocation();
    if (outcome === "script") sdk.readFile.mockRejectedValue(new Error("script failed"));
    if (outcome === "validation") vi.mocked(statFusePath).mockRejectedValueOnce(new Error("validation failed"));
    const result = await runCli(["--fs-config", configPath, "scripts/script.ajs"], invocation);
    expect(result === 0).toBe(outcome === "success");
    expect(sdk.configuredDestroy).toHaveBeenCalledOnce();
    expect(sdk.openRealFuseFileSystem).not.toHaveBeenCalled();
  });

  it.each([
    { args: ["--fs"], root: "/repo/scripts" },
    { args: ["--fs", "--fs-root", "roots"], root: "/repo/roots" },
    { args: ["--fs", "--fs-root", "/srv/legacy"], root: "/srv/legacy" }
  ])("opens and releases native host authority for $args", async ({ args, root }) => {
    const invocation = createInvocation();

    expect(await runCli([...args, "scripts/script.ajs"], { ...invocation, adapter: undefined })).toBe(0);
    expect(sdk.makeFsModule).toHaveBeenCalledExactlyOnceWith({ root, adapter: expect.objectContaining({ destroy: sdk.destroy }) });
    expect(sdk.openRealFuseFileSystem).toHaveBeenCalledExactlyOnceWith("/", undefined);
    expect(sdk.destroy).toHaveBeenCalledTimes(1);
    expect(sdk.resolveFsConfig).not.toHaveBeenCalled();
    expect(sdk.parseFsConfig).not.toHaveBeenCalled();
    expect(invocation.stderr.output()).toBe("");
    expect(JSON.parse(invocation.stdout.output())).toEqual({
      ok: true,
      returnValue: "from configured filesystem"
    });
  });

  it("does not grant filesystem access just because a config file exists", async () => {
    await seedFiles(sourceFs, { [scriptPath]: 'return "no filesystem requested";' });
    vi.mocked(writeFuseFile).mockClear();
    const invocation = createInvocation();

    expect(await runCli(["scripts/script.ajs"], invocation)).toBe(0);
    expect(sdk.makeFsModule).not.toHaveBeenCalled();
    expect(sdk.resolveFsConfig).not.toHaveBeenCalled();
    expect(readFuseFile).toHaveBeenCalledExactlyOnceWith(sourceFs, scriptPath);
  });

  it("still rejects a legacy root without --fs before host reads", async () => {
    const invocation = createInvocation();

    expect(await runCli(["--fs-root", "roots", "scripts/script.ajs"], invocation)).toBe(1);
    expect(invocation.stderr.output()).toContain("--fs-root requires --fs");
    expect(readFuseFile).not.toHaveBeenCalled();
    expect(statFusePath).not.toHaveBeenCalled();
  });

  it.each([memoryConfig, { adapter: { type: "real", options: { root: "/srv/project" } } }])(
    "resolves $adapter.type through the SDK and exposes its module",
    async (config) => {
      const source = JSON.stringify(config);
      await seedFiles(sourceFs, { [configPath]: source });
      const invocation = createInvocation();

      const exitCode = await runCli(
        ["--fs-config", "config/filesystem.json", "scripts/script.ajs"],
        invocation
      );

      expect(exitCode, invocation.stderr.output()).toBe(0);
      expect(sdk.parseFsConfig).toHaveBeenCalledExactlyOnceWith(source);
      expect(sdk.resolveFsConfig).toHaveBeenCalledExactlyOnceWith(config);
      expect(sdk.makeFsModule).toHaveBeenCalledExactlyOnceWith({ adapter });
      expect(sdk.makeFsModule.mock.calls[0]![0].adapter).toBe(adapter);
      expect(readFuseFile).toHaveBeenCalledWith(sourceFs, configPath);
      expect(sdk.readFile).toHaveBeenCalledWith("marker.txt", "utf8");
      expect(JSON.parse(invocation.stdout.output())).toEqual({
        ok: true,
        returnValue: "from configured filesystem"
      });
    }
  );

  it.each([
    { root: "/work" },
    { root: "/work", cwd: "/work/nested" },
    { root: "/work", cwd: "/elsewhere" },
    { cwd: "/elsewhere" }
  ])("forwards SDK virtual paths %j independently of the real host root", async (paths) => {
    const config = {
      adapter: { type: "real", options: { root: "/srv/project" } },
      ...paths
    };
    const resolved = { adapter, ...paths };
    sdk.resolveFsConfig.mockResolvedValue(resolved);
    await seedFiles(sourceFs, { [configPath]: JSON.stringify(config) });
    vi.mocked(writeFuseFile).mockClear();
    const invocation = createInvocation();

    expect(
      await runCli(["--fs-config", configPath, "scripts/script.ajs"], invocation),
      invocation.stderr.output()
    ).toBe(0);
    expect(sdk.resolveFsConfig).toHaveBeenCalledExactlyOnceWith(config);
    expect(sdk.makeFsModule).toHaveBeenCalledExactlyOnceWith(resolved);
    expect(sdk.makeFsModule.mock.calls[0]![0]).toBe(resolved);
    expect(sdk.makeFsModule.mock.calls[0]![0]).not.toHaveProperty("fs");
  });

  it.each(["readonly", "mount", "overlay", "s3", "webdav", "future-adapter"])(
    "passes opaque %s options to the SDK without CLI backend interpretation",
    async (type) => {
      const config = { adapter: { type, options: { sdkOwned: { nested: [1, "value"] } } } };
      await seedFiles(sourceFs, { [configPath]: JSON.stringify(config) });
      const invocation = createInvocation();

      expect(
        await runCli(["--fs-config", configPath, "scripts/script.ajs"], invocation),
        invocation.stderr.output()
      ).toBe(0);
      expect(sdk.resolveFsConfig).toHaveBeenCalledExactlyOnceWith(config);
      expect(sdk.makeFsModule).toHaveBeenCalledExactlyOnceWith({ adapter });
    }
  );

  it.each([
    ["--fs-config", configPath, "--fs"],
    ["--fs", "--fs-config", configPath],
    ["--fs-root", "roots", "--fs-config", configPath]
  ])("rejects mixed configuration %j before any filesystem I/O", async (...args) => {
    const invocation = createInvocation();

    expect(await runCli([...args, "scripts/script.ajs"], invocation)).toBe(1);
    expect(invocation.stderr.output()).toContain("--fs-config");
    expect(invocation.stderr.output()).toContain("cannot be combined");
    expect(readFuseFile).not.toHaveBeenCalled();
    expect(statFusePath).not.toHaveBeenCalled();
    expect(writeFuseFile).not.toHaveBeenCalled();
    expect(sdk.resolveFsConfig).not.toHaveBeenCalled();
    expect(sdk.makeFsModule).not.toHaveBeenCalled();
  });

  it("rejects repeated --fs-config before reading either file", async () => {
    const invocation = createInvocation();

    expect(
      await runCli(
        ["--fs-config", configPath, "--fs-config", "/other.json", "scripts/script.ajs"],
        invocation
      )
    ).toBe(1);
    expect(invocation.stderr.output()).toContain("--fs-config");
    expect(invocation.stderr.output()).toContain("only once");
    expect(readFuseFile).not.toHaveBeenCalled();
    expect(statFusePath).not.toHaveBeenCalled();
  });

  it("reports malformed JSON before reading or statting the script", async () => {
    await seedFiles(sourceFs, { [configPath]: "{" });
    vi.mocked(writeFuseFile).mockClear();
    const invocation = createInvocation();

    expect(await runCli(["--fs-config", configPath, "scripts/script.ajs"], invocation)).toBe(1);
    expect(sdk.parseFsConfig).toHaveBeenCalledExactlyOnceWith("{");
    expect(readFuseFile).toHaveBeenCalledExactlyOnceWith(sourceFs, configPath);
    expect(statFusePath).not.toHaveBeenCalled();
    expect(sdk.resolveFsConfig).not.toHaveBeenCalled();
    expect(sdk.makeFsModule).not.toHaveBeenCalled();
    expect(invocation.stdout.output()).toBe("");
  });

  it.each([
    { config: { adapter: { type: "unknown" } }, message: "Unknown filesystem adapter: unknown" },
    {
      config: { adapter: { type: "real", options: { root: "relative-host" } } },
      message: "adapter.options.root must be an absolute host directory"
    },
    {
      config: { ...memoryConfig, root: "relative-virtual" },
      message: "root must be an absolute virtual path"
    }
  ])("reports SDK validation failure: $message", async ({ config, message }) => {
    await seedFiles(sourceFs, { [configPath]: JSON.stringify(config) });
    vi.mocked(writeFuseFile).mockClear();
    sdk.resolveFsConfig.mockRejectedValue(new TypeError(message));
    const invocation = createInvocation();

    expect(await runCli(["--fs-config", configPath, "scripts/script.ajs"], invocation)).toBe(1);
    expect(invocation.stderr.output()).toContain(message);
    expect(sdk.resolveFsConfig).toHaveBeenCalledExactlyOnceWith(config);
    expect(readFuseFile).toHaveBeenCalledExactlyOnceWith(sourceFs, configPath);
    expect(statFusePath).not.toHaveBeenCalled();
    expect(writeFuseFile).not.toHaveBeenCalled();
    expect(sdk.makeFsModule).not.toHaveBeenCalled();
    expect(invocation.stdout.output()).toBe("");
  });

  it("does not silently lose explicit config when modulesFor supplies other modules", async () => {
    const invocation = createInvocation();

    expect(
      await runCli(["--fs-config", configPath, "scripts/script.ajs"], {
        ...invocation,
        modulesFor: () => ({ custom: { value: 1 } })
      }),
      invocation.stderr.output()
    ).toBe(0);
    expect(sdk.makeFsModule).toHaveBeenCalledExactlyOnceWith({ adapter });
    expect(sdk.readFile).toHaveBeenCalledWith("marker.txt", "utf8");
  });

  it("reports asynchronous adapter construction failure without falling back to host fs", async () => {
    const failure = Object.assign(new Error("Configured filesystem cannot be opened"), {
      code: "EACCES"
    });
    sdk.resolveFsConfig.mockRejectedValue(failure);
    const invocation = createInvocation();

    expect(await runCli(["--fs-config", configPath, "scripts/script.ajs"], invocation)).toBe(1);
    expect(invocation.stderr.output()).toContain(failure.message);
    expect(sdk.resolveFsConfig).toHaveBeenCalledExactlyOnceWith(memoryConfig);
    expect(sdk.makeFsModule).not.toHaveBeenCalled();
    expect(sdk.readFile).not.toHaveBeenCalled();
    expect(invocation.stdout.output()).toBe("");
  });

  it("rejects an existing fs module instead of replacing it with configured access", async () => {
    const existingReadFile = vi.fn();
    const invocation = createInvocation();

    expect(
      await runCli(["--fs-config", configPath, "scripts/script.ajs"], {
        ...invocation,
        modulesFor: () => ({ fs: { readFile: existingReadFile } })
      })
    ).toBe(1);
    expect(invocation.stderr.output()).toContain("fs");
    expect(invocation.stderr.output()).toContain("already registered");
    expect(existingReadFile).not.toHaveBeenCalled();
    expect(sdk.readFile).not.toHaveBeenCalled();
    expect(invocation.stdout.output()).toBe("");
  });
});
