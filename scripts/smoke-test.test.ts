import { afterEach, describe, expect, it, vi } from "vitest";
import ts from "typescript";
import { Volume } from "memfs";

vi.mock("./package-safe.mjs", () => ({
  packageSafeLibraries: vi.fn(async ({ outDir }) => ["safe-fs", "safe-js", "safe-bash"].map(name => ({ directory: `${outDir}/${name}` })))
}));

const originalArguments = process.argv;
afterEach(() => {
  process.argv = originalArguments;
  vi.doUnmock("node:child_process");
  vi.doUnmock("node:fs");
  vi.resetModules();
});

describe("packed smoke build selection", () => {
  it("installs the same-build public peers instead of fetching unpublished versions", async () => {
    const stop = new Error("installation observed");
    const execSync = vi.fn((command: string) => {
      if (command.startsWith("npm install ")) throw stop;
      return "";
    });
    vi.doMock("node:child_process", () => ({ execSync, spawnSync: vi.fn() }));
    vi.doMock("node:fs", async (importOriginal) => ({
      ...(await importOriginal<typeof import("node:fs")>()),
      mkdirSync: vi.fn(),
      mkdtempSync: vi.fn().mockReturnValueOnce("/smoke-owned/pack").mockReturnValueOnce("/smoke-owned/sdk"),
      readdirSync: vi.fn(() => ["poe-code.tgz", "safe-fs.tgz", "safe-bash.tgz"]),
      rmSync: vi.fn()
    }));
    process.argv = [process.execPath, "scripts/smoke-test.ts", "--prebuilt"];
    await expect(import("./smoke-test.js")).rejects.toBe(stop);
    expect(execSync).toHaveBeenCalledWith(
      `npm install "/smoke-owned/pack/poe-code.tgz" "/smoke-owned/pack/safe-fs.tgz" "/smoke-owned/pack/safe-bash.tgz" "typescript@${ts.version}" --loglevel=error`,
      { cwd: "/smoke-owned/sdk", stdio: "pipe" }
    );
  });

  it("checks the generated SDK fixture's public spawn and credentials exports", async () => {
    const volume = Volume.fromJSON({}, "/smoke-owned/sdk");
    volume.mkdirSync("/smoke-owned/sdk", { recursive: true });
    const stop = new Error("SDK fixture ready");
    vi.doMock("node:child_process", () => ({
      execSync: vi.fn(() => ""),
      spawnSync: vi.fn((_binary: string, args: string[]) => {
        if (args[0]?.endsWith("sdk-smoke.mjs")) throw stop;
        return { status: 0, stdout: "", stderr: "" };
      })
    }));
    vi.doMock("node:fs", async (importOriginal) => ({
      ...(await importOriginal<typeof import("node:fs")>()),
      mkdirSync: vi.fn(),
      mkdtempSync: vi.fn().mockReturnValueOnce("/smoke-owned/pack").mockReturnValueOnce("/smoke-owned/sdk"),
      readdirSync: vi.fn(() => ["poe-code.tgz"]),
      writeFileSync: volume.writeFileSync.bind(volume),
      rmSync: vi.fn()
    }));
    process.argv = [process.execPath, "scripts/smoke-test.ts", "--prebuilt"];
    await expect(import("./smoke-test.js")).rejects.toBe(stop);
    const source = String(volume.readFileSync("/smoke-owned/sdk/sdk-smoke.mjs", "utf8"));
    const sdkImport = 'import {getPoeApiKey, spawn} from "poe-code";';
    expect(source).toContain(sdkImport);
    const execute = new Function("getPoeApiKey", "spawn", `return (async () => { ${source.replace(sdkImport, "")} })();`);
    const getPoeApiKey = vi.fn(async () => "smoke-test-key");
    await expect(execute(getPoeApiKey, vi.fn())).resolves.toBeUndefined();
    expect(getPoeApiKey).toHaveBeenCalledOnce();
    await expect(execute(getPoeApiKey, undefined)).rejects.toThrow("Missing spawn SDK");
    await expect(execute(async () => "wrong-key", vi.fn())).rejects.toThrow("Credentials SDK failed");
  });

  it("retains npm installation errors in quiet smoke runs", async () => {
    const failure = new Error("npm error 404 unavailable package tarball");
    const execSync = vi.fn((command: string) => {
      if (command.startsWith("npm install ")) {
        throw command.includes("--silent") ? new Error("Command failed") : failure;
      }
      return "";
    });
    vi.doMock("node:child_process", () => ({ execSync, spawnSync: vi.fn() }));
    vi.doMock("node:fs", async (importOriginal) => ({
      ...(await importOriginal<typeof import("node:fs")>()),
      mkdirSync: vi.fn(),
      mkdtempSync: vi.fn().mockReturnValueOnce("/smoke-owned/pack").mockReturnValueOnce("/smoke-owned/sdk"),
      readdirSync: vi.fn(() => ["poe-code.tgz"]),
      rmSync: vi.fn()
    }));
    process.argv = [process.execPath, "scripts/smoke-test.ts", "--prebuilt"];
    await expect(import("./smoke-test.js")).rejects.toBe(failure);
    expect(execSync).toHaveBeenLastCalledWith(
      `npm install "/smoke-owned/pack/poe-code.tgz" "typescript@${ts.version}" --loglevel=error`,
      { cwd: "/smoke-owned/sdk", stdio: "pipe" }
    );
  });

  it("runs the temporary installed CLI without mutating the global installation", async () => {
    const stop = new Error("installed CLI observed");
    const execSync = vi.fn(() => "");
    const spawnSync = vi.fn(() => {
      throw stop;
    });
    vi.doMock("node:child_process", () => ({ execSync, spawnSync }));
    vi.doMock("node:fs", async (importOriginal) => ({
      ...(await importOriginal<typeof import("node:fs")>()),
      mkdirSync: vi.fn(),
      mkdtempSync: vi
        .fn()
        .mockReturnValueOnce("/smoke-owned/pack")
        .mockReturnValueOnce("/smoke-owned/sdk"),
      readdirSync: vi.fn(() => ["poe-code.tgz"]),
      rmSync: vi.fn()
    }));
    process.argv = [process.execPath, "scripts/smoke-test.ts", "--prebuilt"];
    await expect(import("./smoke-test.js")).rejects.toThrow(stop);
    expect(execSync.mock.calls.some(([command]) => String(command).includes(" -g "))).toBe(false);
    expect(spawnSync).toHaveBeenCalledWith(
      "/smoke-owned/sdk/node_modules/.bin/poe-code",
      ["--version"],
      expect.objectContaining({ cwd: "/smoke-owned/sdk", timeout: 30000 })
    );
  });

  it.each([false, true])("skips only the pack lifecycle when prebuilt=%s", async (prebuilt) => {
    const stop = new Error("packing observed");
    const execSync = vi.fn(() => {
      throw stop;
    });
    vi.doMock("node:child_process", () => ({ execSync, spawnSync: vi.fn() }));
    vi.doMock("node:fs", async (importOriginal) => ({
      ...(await importOriginal<typeof import("node:fs")>()),
      mkdirSync: vi.fn(),
      mkdtempSync: vi.fn(() => "/smoke-owned")
    }));
    process.argv = [process.execPath, "scripts/smoke-test.ts", ...(prebuilt ? ["--prebuilt"] : [])];
    await expect(import("./smoke-test.js")).rejects.toThrow(stop);
    expect(execSync).toHaveBeenCalledWith(
      `npm pack --pack-destination "/smoke-owned" --silent${prebuilt ? " --ignore-scripts" : ""}`,
      { stdio: "pipe" }
    );
  });
});
