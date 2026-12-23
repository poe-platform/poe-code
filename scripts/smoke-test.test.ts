import type { ExecSyncOptions } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFsFromVolume, Volume } from "memfs";

const originalArguments = process.argv;
const originalExitCode = process.exitCode;
const rootManifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const stageRootPackage = vi.fn();
const volume = new Volume();
const execSync = vi.fn<(command: string, options?: ExecSyncOptions) => string>();
const spawnSync = vi.fn();

beforeEach(() => {
  volume.reset();
  volume.mkdirSync("/smoke-owned/pack", { recursive: true });
  volume.mkdirSync("/smoke-owned/sdk", { recursive: true });
  stageRootPackage.mockReset();
  execSync.mockReset().mockImplementation(command => command.startsWith("npm query ") ? "[]" : "");
  spawnSync.mockReset().mockReturnValue({ status: 0, stdout: "", stderr: "" });
  vi.doMock("./stage-root-package.mjs", () => ({ stageRootPackage }));
  vi.doMock("node:child_process", async importOriginal => ({
    ...(await importOriginal<typeof import("node:child_process")>()), execSync, spawnSync
  }));
  vi.doMock("node:fs", async (importOriginal) => ({
    ...(await importOriginal<typeof import("node:fs")>()),
    mkdirSync: (directory, options) => {
      volume.mkdirSync(directory, options);
      if (directory === "/smoke-owned/sdk/npm" || directory === "/smoke-owned/sdk/bun") {
        const canonical = directory + "/node_modules/@poe-platform/safe-fs";
        volume.mkdirSync(canonical, { recursive: true });
        volume.writeFileSync(canonical + "/package.json", JSON.stringify({ name: "@poe-platform/safe-fs" }));
        const installed = directory + "/node_modules/poe-code";
        volume.mkdirSync(installed, { recursive: true });
        volume.writeFileSync(installed + "/package.json", JSON.stringify({ name: "poe-code",
          bin: { "poe-superintendent-mcp": "dist/dist/bin/poe-superintendent-mcp.js" }
        }));
      }
    },
    mkdtempSync: vi.fn().mockReturnValueOnce("/smoke-owned/pack").mockReturnValueOnce("/smoke-owned/sdk"),
    readdirSync: vi.fn((directory, options) => options?.recursive
      ? volume.readdirSync(directory, options) : ["poe-code.tgz"]),
    readFileSync: (filename, options) => volume.existsSync(filename)
      ? volume.readFileSync(filename, options) : readFileSync(filename, options),
    promises: createFsFromVolume(volume).promises,
    writeFileSync: (filename, contents) => {
      volume.writeFileSync(filename, contents);
      for (const installer of ["npm", "bun"]) {
        const directory = "/smoke-owned/sdk/" + installer;
        if (filename !== directory + "/package.json") continue;
        const { dependencies } = JSON.parse(String(contents));
        const specifier = dependencies["poe-code"];
        volume.writeFileSync(directory + (installer === "npm" ? "/package-lock.json" : "/bun.lock"), JSON.stringify(
          installer === "npm" ? { lockfileVersion: 3, packages: {
            "": { dependencies },
            "node_modules/poe-code": { version: "20.0.3", resolved: "file:" + path.relative(directory, specifier.slice(5)) },
            "node_modules/public-helper": { version: "1.0.0", resolved: "https://registry.npmjs.org/public-helper/-/public-helper-1.0.0.tgz" }
          } } : { lockfileVersion: 2, workspaces: { "": { dependencies } }, packages: {
            "poe-code": ["poe-code@" + specifier.slice(5), {}, "sha512-root"],
            "public-helper": ["public-helper@1.0.0", "", {}, "sha512-public"]
          } }
        ));
      }
    },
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
  it("configures and restores real files inside each disposable consumer home", async () => {
    await import("./smoke-test.js");
    for (const installer of ["npm", "bun"]) {
      const directory = `/smoke-owned/sdk/${installer}`;
      for (const agent of ["claude-code", "codex", "opencode"]) {
        for (const command of ["configure", "unconfigure"]) {
          expect(spawnSync).toHaveBeenCalledWith(directory + "/node_modules/.bin/poe-code",
            command === "configure" ? [command, agent, "--provider", "cloudflare", "--yes", "--verbose"] : [command, agent, "--yes", "--verbose"],
            expect.objectContaining({ env: expect.objectContaining({
              HOME: directory + "/home", USERPROFILE: directory + "/home",
              XDG_CONFIG_HOME: directory + "/home/.config", POE_AUTH_BACKEND: "file",
              CF_AIG_TOKEN: "smoke-test-key", CF_AIG_BASE_URL: "https://gateway.example.test"
            }) }));
        }
      }
    }
    expect(spawnSync.mock.calls.every(([, args]) => !args.includes("--dry-run"))).toBe(true);
  });

  it.each(["npm", "bun"].flatMap(installer => [
    "https://npm.pkg.github.com/download/helper/1.0.0/archive",
    "git+https://github.com/example/helper.git#abcdef",
    "file:../../checkout/helper.tgz"
  ].map(resolved => ({ installer, resolved }))))(
    "rejects $installer external dependencies resolved from $resolved", async ({ installer, resolved }) => {
      spawnSync.mockImplementationOnce(() => {
        const filename = `/smoke-owned/sdk/${installer}/` + (installer === "npm" ? "package-lock.json" : "bun.lock");
        const lock = JSON.parse(String(volume.readFileSync(filename, "utf8")));
        lock.packages[installer === "npm" ? "node_modules/public-helper" : "public-helper"] = installer === "npm"
          ? { version: "1.0.0", resolved }
          : ["public-helper@" + resolved, {}, "sha512-private"];
        volume.writeFileSync(filename, JSON.stringify(lock));
        return { status: 0, stdout: "", stderr: "" };
      });
      await expect(import("./smoke-test.js")).rejects.toThrow("Non-public npm dependency");
      const { rmSync } = await import("node:fs");
      expect(rmSync).toHaveBeenCalledWith("/smoke-owned/sdk", { recursive: true, force: true });
    }
  );

  it.each(["npm", "bun"])("rejects a %s lock selecting another root tarball", async installer => {
    spawnSync.mockImplementationOnce(() => {
      const filename = `/smoke-owned/sdk/${installer}/` + (installer === "npm" ? "package-lock.json" : "bun.lock");
      const lock = JSON.parse(String(volume.readFileSync(filename, "utf8")));
      if (installer === "npm") lock.packages["node_modules/poe-code"].resolved = "file:../../different.tgz";
      else lock.packages["poe-code"][0] = "poe-code@/smoke-owned/different.tgz";
      volume.writeFileSync(filename, JSON.stringify(lock));
      return { status: 0, stdout: "", stderr: "" };
    });
    await expect(import("./smoke-test.js")).rejects.toThrow("Incorrect installed tarball");
  });

  it.each(["npm", "bun"])("rejects a nested %s dependency with the root package's name", async installer => {
    spawnSync.mockImplementationOnce(() => {
      const filename = `/smoke-owned/sdk/${installer}/` + (installer === "npm" ? "package-lock.json" : "bun.lock");
      const lock = JSON.parse(String(volume.readFileSync(filename, "utf8")));
      lock.packages[installer === "npm" ? "node_modules/public-helper/node_modules/poe-code" : "public-helper/poe-code"] =
        installer === "npm" ? { version: "20.0.3", resolved: "file:../../checkout.tgz" }
          : ["poe-code@file:../../checkout.tgz", {}];
      volume.writeFileSync(filename, JSON.stringify(lock));
      return { status: 0, stdout: "", stderr: "" };
    });
    await expect(import("./smoke-test.js")).rejects.toThrow("Non-public npm dependency");
  });

  it.each(["npm", "bun"].flatMap(installer =>
    ["local dependency", "linked manifest", "escaping link"].map(defect => ({ installer, defect }))))(
    "rejects $installer installed runtime defects: $defect", async ({ installer, defect }) => {
      spawnSync.mockImplementationOnce(() => {
        const modules = `/smoke-owned/sdk/${installer}/node_modules`;
        const nested = modules + "/poe-code/dist/node_modules/helper";
        volume.mkdirSync(nested, { recursive: true });
        if (defect === "local dependency") {
          volume.writeFileSync(nested + "/package.json", JSON.stringify({
            name: "helper", dependencies: { fs: "file:../../checkout/safe-fs" }
          }));
        } else if (defect === "linked manifest") {
          volume.symlinkSync(modules + "/@poe-platform/safe-fs/package.json", nested + "/package.json");
        } else {
          volume.mkdirSync("/checkout-only", { recursive: true });
          volume.symlinkSync("/checkout-only", nested + "/runtime");
        }
        return { status: 0, stdout: "", stderr: "" };
      });
      await expect(import("./smoke-test.js")).rejects.toThrow(
        defect === "local dependency" ? "Local runtime dependency" :
          defect === "linked manifest" ? "Duplicate SafeFS runtime" : "Installed link escapes node_modules"
      );
      const { rmSync } = await import("node:fs");
      for (const directory of ["pack", "sdk"]) {
        expect(rmSync).toHaveBeenCalledWith("/smoke-owned/" + directory, { recursive: true, force: true });
      }
    }
  );

  it.each(["valid", "filesystem any", "inode bigint", "handle identity", "legacy FileSystem", "legacy FileDescriptor", "legacy FileSystemCapabilities"])(
    "checks emitted filesystem type safety: %s", async defect => {
      let checked = 0;
      spawnSync.mockImplementation((_binary: string, args: string[], options: { cwd: string }) => {
        if (!args.includes("tsconfig.declarations.json")) return { status: 0 };
        checked++;
        const filename = path.join(options.cwd, "declaration-consumer.mts");
        const source = String(volume.readFileSync(filename, "utf8"));
        const declarations = `
          ${defect.startsWith("legacy ") ? `export interface ${defect.slice("legacy ".length)} {}` : ""}
          declare const inode: unique symbol, file: unique symbol, directory: unique symbol;
          type Inode = ${defect === "inode bigint" ? "bigint" : "{ readonly [inode]: true }"};
          type File = { readonly [file]: true };
          type Directory = ${defect === "handle identity" ? "File" : "{ readonly [directory]: true }"};
          export interface FuseFileSystem {
            root: Inode;
            getattr(ino: Inode): Promise<void>;
            open(ino: Inode, options: { access: "read" }): Promise<File>;
            opendir(ino: Inode): Promise<Directory>;
            read(ino: Inode, handle: File, offset: bigint, size: number): Promise<Uint8Array>;
            readdir(ino: Inode, handle: Directory, offset: bigint, size: number): Promise<void>;
          }
          export declare const fs: ${defect === "filesystem any" ? "any" : "FuseFileSystem"};
          export declare function createMemoryFuseFileSystem(): FuseFileSystem;

        `;
        const compilerOptions: ts.CompilerOptions = {
          strict: true, noEmit: true, types: [], target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ESNext, lib: ["lib.es2022.d.ts"]
        };
        const host = ts.createCompilerHost(compilerOptions);
        const getSourceFile = host.getSourceFile.bind(host);
        host.getSourceFile = (file, languageVersion, ...rest) => file === filename
          ? ts.createSourceFile(file, source, languageVersion, true)
          : file === "/installed.d.ts" ? ts.createSourceFile(file, declarations, languageVersion, true)
            : getSourceFile(file, languageVersion, ...rest);
        host.resolveModuleNames = names => names.map(() => ({ resolvedFileName: "/installed.d.ts" }));
        const diagnostics = ts.getPreEmitDiagnostics(ts.createProgram([filename], compilerOptions, host));
        expect(diagnostics.every(diagnostic => diagnostic.code === 2578)).toBe(true);
        return { status: diagnostics.length ? 1 : 0 };
      });
      await import("./smoke-test.js");
      expect(checked).toBe(2);
      expect(process.exitCode).toBe(defect === "valid" ? originalExitCode : 1);
    }
  );

  it.each(["npm", "bun"])("fails when %s cannot resolve the tarball's peers without consumer overrides", async installer => {
    const failure = new Error("Package peers do not resolve to one filesystem");
    execSync.mockImplementation((command, options) => {
      if (command.startsWith(installer + " install ")) {
        const manifest = JSON.parse(String(volume.readFileSync(path.join(String(options?.cwd), "package.json"), "utf8")));
        if (!("@poe-platform/safe-fs" in manifest.dependencies)) throw failure;
      }
      return command.startsWith("npm query ") ? "[]" : "";
    });
    await expect(import("./smoke-test.js")).rejects.toBe(failure);
    expect(spawnSync).not.toHaveBeenCalled();
    const { rmSync } = await import("node:fs");
    for (const directory of ["pack", "sdk"]) {
      expect(rmSync).toHaveBeenCalledWith("/smoke-owned/" + directory, { recursive: true, force: true });
    }
  });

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

  it.each(["/download/poe-code.tgz", "out/published package.tgz"])("installs tarball %s without rebuilding or repacking it", async tarball => {
    process.argv = [process.execPath, "scripts/smoke-test.ts", "--tarball", tarball];
    await import("./smoke-test.js");
    expect(stageRootPackage).not.toHaveBeenCalled();
    expect(execSync.mock.calls.map(([command]) => command)).toEqual([
      "npm install --no-audit --no-fund --loglevel=error",
      "bun install --no-cache"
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

  it("checks anonymous npm and Bun consumers using the tarball's own dependency resolution", async () => {
    await import("./smoke-test.js");
    expect(stageRootPackage).toHaveBeenCalledWith(expect.any(String), "/smoke-owned/pack/package", []);
    expect(execSync.mock.calls.map(([command]) => command)).toEqual([
      "npm query .bundled --workspaces=false",
      'npm pack "/smoke-owned/pack/package" --pack-destination "/smoke-owned/pack" --silent --ignore-scripts',
      "npm install --no-audit --no-fund --loglevel=error",
      "bun install --no-cache"
    ]);
    for (const installer of ["npm", "bun"]) {
      const directory = "/smoke-owned/sdk/" + installer;
      const manifest = JSON.parse(String(volume.readFileSync(directory + "/package.json", "utf8")));
      expect(manifest.dependencies).toEqual({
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
      expect(options?.env?.NPM_CONFIG_CACHE).toBe("/smoke-owned/sdk/fresh-npm-cache");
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

  it.each(["npm install ", "bun install "])(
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

  it.each(["sdk-smoke.mjs", "credentials-smoke.mjs", "config-smoke.mjs", "node_modules/typescript/bin/tsc6", "root-fuse-consumer.mjs", "packed-superintendent-mcp.mjs"])(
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
