import type { ExecSyncOptions } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Volume } from "memfs";

const originalArguments = process.argv;
const originalExitCode = process.exitCode;
const rootManifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const stageRootPackage = vi.fn();
const volume = new Volume();
const execSync = vi.fn<(command: string, options?: ExecSyncOptions) => string>();
const execFileSync = vi.fn();
const spawnSync = vi.fn();

beforeEach(() => {
  volume.reset();
  volume.mkdirSync("/smoke-owned/pack", { recursive: true });
  volume.mkdirSync("/smoke-owned/sdk", { recursive: true });
  stageRootPackage.mockReset();
  execSync.mockReset().mockImplementation(command => command.startsWith("npm query ") ? "[]" : "");
  execFileSync.mockReset().mockReturnValue(JSON.stringify({ peerDependencies: rootManifest.peerDependencies }));
  spawnSync.mockReset().mockReturnValue({ status: 0, stdout: "", stderr: "" });
  vi.doMock("./stage-root-package.mjs", () => ({ stageRootPackage }));
  vi.doMock("node:child_process", () => ({ execSync, execFileSync, spawnSync }));
  vi.doMock("node:fs", async (importOriginal) => ({
    ...(await importOriginal<typeof import("node:fs")>()),
    mkdirSync: (directory, options) => {
      volume.mkdirSync(directory, options);
      if (directory === "/smoke-owned/sdk/npm" || directory === "/smoke-owned/sdk/bun") {
        const canonical = directory + "/node_modules/@poe-platform/safe-fs";
        volume.mkdirSync(canonical, { recursive: true });
        volume.writeFileSync(canonical + "/package.json", JSON.stringify({ name: "@poe-platform/safe-fs" }));
      }
    },
    mkdtempSync: vi.fn().mockReturnValueOnce("/smoke-owned/pack").mockReturnValueOnce("/smoke-owned/sdk"),
    readdirSync: vi.fn((directory, options) => options?.recursive
      ? volume.readdirSync(directory, options) : ["poe-code.tgz"]),
    readFileSync: (filename, options) => volume.existsSync(filename)
      ? volume.readFileSync(filename, options) : readFileSync(filename, options),
    realpathSync: volume.realpathSync.bind(volume),
    writeFileSync: volume.writeFileSync.bind(volume),
    rmSync: vi.fn()
  }));
  process.argv = [process.execPath, "scripts/smoke-test.ts", "--prebuilt"];
});

afterEach(() => {
  process.argv = originalArguments;
  process.exitCode = originalExitCode;
  vi.doUnmock("node:child_process");
  vi.doUnmock("node:fs");
  vi.doUnmock("./stage-root-package.mjs");
  vi.resetModules();
});

describe("packed smoke build selection", () => {
  it.each([
    ["npm", "@poe-platform/safe-fs"],
    ["bun", "@poe-platform/safe-fs"],
    ["npm", "@poe-code/safe-fs"]
  ])("rejects a nested %s consumer core named %s", async (installer, name) => {
    const nested = `/smoke-owned/sdk/${installer}/node_modules/poe-code/dist/node_modules/providers/node_modules/@poe-code/safe-fs`;
    const installed = spawnSync.getMockImplementation()!;
    spawnSync.mockImplementation((...args) => {
      const result = installed(...args);
      volume.mkdirSync(nested, { recursive: true });
      volume.writeFileSync(nested + "/package.json", JSON.stringify({ name, version: "1.0.0" }));
      return result;
    });
    await expect(import("./smoke-test.js")).rejects.toThrow("Duplicate SafeFS runtime: " + nested);
    const { rmSync } = await import("node:fs");
    for (const directory of ["pack", "sdk"]) {
      expect(rmSync).toHaveBeenCalledWith("/smoke-owned/" + directory, { recursive: true, force: true });
    }
  });

  it("accepts a canonical SafeFS linked from the installer's package store", async () => {
    spawnSync.mockImplementationOnce(() => {
      const modules = "/smoke-owned/sdk/bun/node_modules";
      const canonical = modules + "/@poe-platform/safe-fs";
      const stored = modules + "/.bun/safe-fs/node_modules/@poe-platform/safe-fs";
      volume.mkdirSync(path.dirname(stored), { recursive: true });
      volume.renameSync(canonical, stored);
      volume.symlinkSync(stored, canonical);
      volume.writeFileSync(modules + "/package.json", JSON.stringify({ name: "unrelated-package" }));
      return { status: 0, stdout: "", stderr: "" };
    });
    await expect(import("./smoke-test.js")).resolves.toBeDefined();
    expect(spawnSync).toHaveBeenCalledWith("bun", ["/smoke-owned/sdk/bun/root-fuse-consumer.mjs"], expect.any(Object));
  });

  it("installs the inspected tarball's peers instead of the checkout's versions", async () => {
    const tarball = "/download/another release.tgz";
    const peers = {
      "@poe-platform/safe-fs": "1.0.79",
      "@poe-platform/safe-bash": "1.0.79"
    };
    process.argv = [process.execPath, "scripts/smoke-test.ts", "--tarball", tarball];
    execFileSync.mockReturnValue(JSON.stringify({ peerDependencies: peers }));
    await import("./smoke-test.js");
    for (const installer of ["npm", "bun"]) {
      const manifest = JSON.parse(String(volume.readFileSync(`/smoke-owned/sdk/${installer}/package.json`, "utf8")));
      expect(manifest.dependencies).toMatchObject(peers);
    }
    expect(execFileSync).toHaveBeenCalledWith("tar", ["-xOzf", tarball, "package/package.json"], { encoding: "utf8" });
  });

  it("stops before installation when the tarball manifest cannot be read", async () => {
    const failure = new Error("tarball has no package/package.json");
    process.argv = [process.execPath, "scripts/smoke-test.ts", "--tarball", "/download/broken.tgz"];
    execFileSync.mockImplementation(() => { throw failure; });
    await expect(import("./smoke-test.js")).rejects.toBe(failure);
    expect(execSync).not.toHaveBeenCalled();
    expect(spawnSync).not.toHaveBeenCalled();
    const { rmSync } = await import("node:fs");
    expect(rmSync).toHaveBeenCalledWith("/smoke-owned/pack", { recursive: true, force: true });
    expect(rmSync).toHaveBeenCalledWith("/smoke-owned/sdk", { recursive: true, force: true });
  });

  it.each(["/download/poe-code.tgz", "out/published package.tgz"])("installs tarball %s without rebuilding or repacking it", async tarball => {
    process.argv = [process.execPath, "scripts/smoke-test.ts", "--tarball", tarball];
    await import("./smoke-test.js");
    expect(stageRootPackage).not.toHaveBeenCalled();
    expect(execSync.mock.calls.map(([command]) => command)).toEqual([
      "npm install --package-lock-only --ignore-scripts --no-audit --no-fund --loglevel=error",
      "npm ci --no-audit --no-fund --cache ../fresh-npm-cache --loglevel=error",
      "bun install --lockfile-only --no-cache",
      "bun install --frozen-lockfile --no-cache"
    ]);
    for (const installer of ["npm", "bun"]) {
      const directory = "/smoke-owned/sdk/" + installer;
      const manifest = JSON.parse(String(volume.readFileSync(directory + "/package.json", "utf8")));
      expect(manifest.dependencies["poe-code"]).toBe("file:" + path.resolve(tarball));
      expect(spawnSync).toHaveBeenCalledWith(directory + "/node_modules/.bin/poe-code", ["--version"], expect.any(Object));
    }
    const { rmSync } = await import("node:fs");
    expect(rmSync).not.toHaveBeenCalledWith(path.resolve(tarball), expect.anything());
  });

  it("checks anonymous npm and Bun consumers with directly installed canonical peers", async () => {
    await import("./smoke-test.js");
    expect(stageRootPackage).toHaveBeenCalledWith(expect.any(String), "/smoke-owned/pack/package", []);
    expect(execSync.mock.calls.map(([command]) => command)).toEqual([
      "npm query .bundled --workspaces=false",
      'npm pack "/smoke-owned/pack/package" --pack-destination "/smoke-owned/pack" --silent --ignore-scripts',
      "npm install --package-lock-only --ignore-scripts --no-audit --no-fund --loglevel=error",
      "npm ci --no-audit --no-fund --cache ../fresh-npm-cache --loglevel=error",
      "bun install --lockfile-only --no-cache",
      "bun install --frozen-lockfile --no-cache"
    ]);
    for (const installer of ["npm", "bun"]) {
      const directory = "/smoke-owned/sdk/" + installer;
      const manifest = JSON.parse(String(volume.readFileSync(directory + "/package.json", "utf8")));
      expect(manifest.dependencies).toEqual({
        ...rootManifest.peerDependencies,
        "poe-code": "file:/smoke-owned/pack/poe-code.tgz",
        typescript: rootManifest.devDependencies.typescript,
        "@types/node": expect.stringContaining("https://registry.npmjs.org/@types/node/-/node-")
      });
      expect(String(volume.readFileSync(directory + "/.npmrc", "utf8"))).toBe(
        "registry=https://registry.npmjs.org/\n@poe-platform:registry=https://registry.npmjs.org/\n@poe-code:registry=https://registry.npmjs.org/\n");
      expect(spawnSync).toHaveBeenCalledWith(directory + "/node_modules/.bin/poe-code", ["--version"],
        expect.objectContaining({ cwd: directory, timeout: 30000 }));
      for (const fixture of ["sdk-smoke.mjs", "credentials-smoke.mjs", "config-smoke.mjs"]) {
        expect(spawnSync).toHaveBeenCalledWith(process.execPath,
          ["--permission", "--allow-fs-read=" + directory, directory + "/" + fixture],
          expect.objectContaining({ cwd: directory }));
      }
    }
    for (const [, options] of execSync.mock.calls.slice(2)) {
      expect(options?.env?.NPM_CONFIG_REGISTRY).toBe("https://registry.npmjs.org/");
      expect(options?.env?.NPM_CONFIG_USERCONFIG).toBe("/smoke-owned/sdk/empty.npmrc");
      expect(options?.env?.NPM_CONFIG_GLOBALCONFIG).toBe("/smoke-owned/sdk/empty-global.npmrc");
      expect(options?.env?.NPM_CONFIG_CACHE).toBe("/smoke-owned/sdk/lock-cache");
      for (const name of ["NODE_AUTH_TOKEN", "NPM_TOKEN", "GH_TOKEN", "GITHUB_TOKEN", "GH_PACKAGES_TOKEN"]) expect(options?.env).not.toHaveProperty(name);
    }
    expect(execSync.mock.calls.some(([command]) => command.includes(" -g "))).toBe(false);
  });

  it("checks the generated SDK fixture's public spawn and credentials exports", async () => {
    const stop = new Error("SDK fixture ready");
    spawnSync.mockImplementation((_binary: string, args: string[]) => {
      if (args.some(argument => argument.endsWith("sdk-smoke.mjs"))) throw stop;
      return { status: 0, stdout: "", stderr: "" };
    });
    await expect(import("./smoke-test.js")).rejects.toBe(stop);
    const source = String(volume.readFileSync("/smoke-owned/sdk/npm/sdk-smoke.mjs", "utf8"));
    const sdkImport = 'import {getPoeApiKey, spawn} from "poe-code";';
    expect(source).toContain(sdkImport);
    const execute = new Function("getPoeApiKey", "spawn", `return (async () => { ${source.replace(sdkImport, "")} })();`);
    const getPoeApiKey = vi.fn(async () => "smoke-test-key");
    await expect(execute(getPoeApiKey, vi.fn())).resolves.toBeUndefined();
    expect(getPoeApiKey).toHaveBeenCalledOnce();
    await expect(execute(getPoeApiKey, undefined)).rejects.toThrow("Missing spawn SDK");
    await expect(execute(async () => "wrong-key", vi.fn())).rejects.toThrow("Credentials SDK failed");
  });

  it.each(["npm install ", "npm ci ", "bun install --lockfile-only", "bun install --frozen-lockfile"])(
    "retains %s errors and removes both consumers", async prefix => {
      const failure = new Error("unavailable package tarball");
      execSync.mockImplementation(command => {
        if (command.startsWith(prefix)) throw failure;
        return command.startsWith("npm query ") ? "[]" : "";
      });
      await expect(import("./smoke-test.js")).rejects.toBe(failure);
      expect(spawnSync).not.toHaveBeenCalled();
      const { rmSync } = await import("node:fs");
      for (const directory of ["pack", "sdk"]) expect(rmSync).toHaveBeenCalledWith("/smoke-owned/" + directory, { recursive: true, force: true });
    });

  it("checks the Bun consumer even when an npm consumer smoke fails", async () => {
    spawnSync.mockImplementation((binary: string) => ({ status: binary.includes("/npm/") ? 1 : 0, stdout: "", stderr: "" }));
    await import("./smoke-test.js");
    expect(process.exitCode).toBe(1);
    expect(spawnSync).toHaveBeenCalledWith("/smoke-owned/sdk/bun/node_modules/.bin/poe-code", ["--version"], expect.any(Object));
  });

  it.each(["sdk-smoke.mjs", "credentials-smoke.mjs", "config-smoke.mjs", "node_modules/typescript/bin/tsc6", "root-fuse-consumer.mjs"])(
    "rejects an installed consumer when %s fails", async target => {
      spawnSync.mockImplementation((_binary: string, args: string[]) => ({
        status: args.some(argument => argument.endsWith(target)) ? 1 : 0, stdout: "", stderr: ""
      }));
      await import("./smoke-test.js");
      expect(process.exitCode).toBe(1);
      for (const installer of ["npm", "bun"]) {
        expect(spawnSync).toHaveBeenCalledWith(process.execPath,
          expect.arrayContaining([`/smoke-owned/sdk/${installer}/${target}`]),
          expect.objectContaining({ cwd: `/smoke-owned/sdk/${installer}` }));
      }
      const { rmSync } = await import("node:fs");
      for (const directory of ["pack", "sdk"]) expect(rmSync).toHaveBeenCalledWith("/smoke-owned/" + directory, { recursive: true, force: true });
    });

  it("confines FUSE runtime checks to each installed consumer", async () => {
    await import("./smoke-test.js");
    for (const installer of ["npm", "bun"]) {
      const directory = `/smoke-owned/sdk/${installer}`;
      expect(spawnSync).toHaveBeenCalledWith(process.execPath,
        ["--permission", "--allow-fs-read=" + directory, directory + "/root-fuse-consumer.mjs"],
        expect.objectContaining({ cwd: directory }));
    }
  });

  it("runs the FUSE consumer with Bun for both installation layouts", async () => {
    await import("./smoke-test.js");
    for (const installer of ["npm", "bun"]) {
      const directory = `/smoke-owned/sdk/${installer}`;
      expect(spawnSync).toHaveBeenCalledWith("bun", [directory + "/root-fuse-consumer.mjs"],
        expect.objectContaining({ cwd: directory, timeout: 30000 }));
    }
  });

  it.each([1, null])("rejects a failed Bun FUSE runtime with status %s and cleans up", async status => {
    spawnSync.mockImplementation((binary: string) => ({
      status: binary === "bun" ? status : 0, stdout: "", stderr: ""
    }));
    await import("./smoke-test.js");
    expect(process.exitCode).toBe(1);
    const { rmSync } = await import("node:fs");
    for (const directory of ["pack", "sdk"]) {
      expect(rmSync).toHaveBeenCalledWith("/smoke-owned/" + directory, { recursive: true, force: true });
    }
  });

  it("confines FUSE compilation reads and emitted files to each installed consumer", async () => {
    await import("./smoke-test.js");
    for (const installer of ["npm", "bun"]) {
      const directory = `/smoke-owned/sdk/${installer}`;
      expect(spawnSync).toHaveBeenCalledWith(process.execPath,
        ["--permission", "--allow-fs-read=" + directory, "--allow-fs-write=" + directory,
          directory + "/node_modules/typescript/bin/tsc6", "-p", "tsconfig.json"],
        expect.objectContaining({ cwd: directory }));
    }
  });

  it("checks a second consumer against emitted FUSE declarations in both installations", async () => {
    await import("./smoke-test.js");
    for (const installer of ["npm", "bun"]) {
      const directory = `/smoke-owned/sdk/${installer}`;
      const producer = JSON.parse(String(volume.readFileSync(directory + "/tsconfig.json", "utf8")));
      expect(producer.compilerOptions).toMatchObject({ declaration: true, declarationDir: "types", strict: true });
      const consumer = JSON.parse(String(volume.readFileSync(directory + "/tsconfig.declarations.json", "utf8")));
      expect(consumer.files).toEqual(["declaration-consumer.mts"]);
      expect(consumer.compilerOptions).toMatchObject({ strict: true, noEmit: true });
      expect(consumer.compilerOptions.skipLibCheck).not.toBe(true);
      expect(String(volume.readFileSync(directory + "/declaration-consumer.mts", "utf8")))
        .toContain('from "./types/root-fuse-consumer.mjs"');
      expect(spawnSync).toHaveBeenCalledWith(process.execPath,
        ["--permission", "--allow-fs-read=" + directory,
          directory + "/node_modules/typescript/bin/tsc6", "-p", "tsconfig.declarations.json"],
        expect.objectContaining({ cwd: directory }));
    }
  });

  it.each([1, null])("rejects unusable emitted FUSE declarations with compiler status %s", async status => {
    spawnSync.mockImplementation((_binary: string, args: string[]) => ({
      status: args.includes("tsconfig.declarations.json") ? status : 0,
      stdout: "", stderr: args.includes("tsconfig.declarations.json")
        ? "Consumer declaration cannot resolve its filesystem type" : ""
    }));
    await import("./smoke-test.js");
    expect(process.exitCode).toBe(1);
    for (const installer of ["npm", "bun"]) {
      expect(spawnSync).toHaveBeenCalledWith(process.execPath,
        expect.arrayContaining(["tsconfig.declarations.json"]),
        expect.objectContaining({ cwd: `/smoke-owned/sdk/${installer}` }));
      expect(spawnSync).not.toHaveBeenCalledWith(process.execPath,
        expect.arrayContaining([`/smoke-owned/sdk/${installer}/root-fuse-consumer.mjs`]), expect.anything());
    }
    const { rmSync } = await import("node:fs");
    for (const directory of ["pack", "sdk"]) {
      expect(rmSync).toHaveBeenCalledWith("/smoke-owned/" + directory, { recursive: true, force: true });
    }
  });

  it.each([false, true])("stages the publication and builds only when prebuilt=%s is false", async prebuilt => {
    const stop = new Error("packing observed");
    execSync.mockImplementation(command => {
      if (command.startsWith("npm pack ")) throw stop;
      return command.startsWith("npm query ") ? "[]" : "";
    });
    process.argv = [process.execPath, "scripts/smoke-test.ts", ...(prebuilt ? ["--prebuilt"] : [])];
    await expect(import("./smoke-test.js")).rejects.toBe(stop);
    expect(execSync.mock.calls.some(([command]) => command === "npm run build")).toBe(!prebuilt);
    expect(stageRootPackage).toHaveBeenCalledWith(expect.any(String), "/smoke-owned/pack/package", []);
  });
});
