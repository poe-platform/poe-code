import { EventEmitter } from "node:events";
import { readFileSync, readdirSync } from "node:fs";
import { createFsFromVolume, Volume } from "memfs";
import { describe, expect, it, vi } from "vitest";
import { buildWorkspaces, parseWorkspaceArguments, testWorkspaces } from "./build-workspaces.mjs";
import { createCheckCache } from "./check-cache.mjs";

function fixture(root = "/repo") {
  const files = {
    "package.json": JSON.stringify({ name: "root", workspaces: ["packages/*"] }),
    "turbo.json": JSON.stringify({ tasks: { build: { dependsOn: ["^build"], outputs: ["dist/**"] } } }),
    "packages/alpha/package.json": JSON.stringify({ name: "alpha", scripts: { build: "tsc" }, dependencies: { beta: "*" } }),
    "packages/beta/package.json": JSON.stringify({ name: "beta", scripts: { build: "tsc" } }),
    "packages/alpha/src/index.ts": "alpha", "packages/beta/src/index.ts": "beta"
  };
  const fileSystem = createFsFromVolume(Volume.fromJSON(Object.fromEntries(Object.entries(files).map(([file, value]) => [root + "/" + file, value]))));
  const host = Object.assign(new EventEmitter(), { platform: "linux", execPath: process.execPath, kill: vi.fn() });
  const spawn = vi.fn((_command, args) => {
    const workspace = args.find(arg => arg.startsWith("--workspace=")).slice("--workspace=".length);
    fileSystem.mkdirSync(root + "/" + workspace + "/dist", { recursive: true });
    fileSystem.writeFileSync(root + "/" + workspace + "/dist/index.js", "built " + workspace);
    const child = new EventEmitter();
    queueMicrotask(() => child.emit("close", 0, null));
    return child;
  });
  return { root, fileSystem, host, spawn, environment: { npm_execpath: "/owned/npm-cli.js" },
    cacheStore: createCheckCache({ directory: "/cache", fileSystem }), cacheFiles: Object.keys(files) };
}

describe("workspace build caching", () => {
  it("reuses eligible Rust unit build prerequisites and invalidates Cargo dependencies", async () => {
    const state = fixture(process.cwd());
    const manifest = {name: "native-rust", scripts: {
      build: "node ../mcp-protocol-rust/scripts/cargo.mjs build",
      "test:unit": "node ../mcp-protocol-rust/scripts/cargo.mjs test"
    }};
    state.fileSystem.writeFileSync(state.root + "/package.json", JSON.stringify({
      name: "root", workspaces: ["packages/native-rust"], scripts: {"test:unit": "node root-unit.mjs"}
    }));
    state.fileSystem.writeFileSync(state.root + "/turbo.json", JSON.stringify({tasks: {
      build: {dependsOn: ["^build"], outputs: ["dist/**"]}, "native-rust#test:unit": {dependsOn: ["build"]}
    }}));
    const files = {
      "packages/native-rust/package.json": JSON.stringify(manifest),
      "packages/native-rust/Cargo.toml": '[dependencies]\ncodec = { path = "../shared-codec" }',
      "packages/native-rust/bindings/Cargo.toml": '[dependencies]\ncore = { path = ".." }',
      "packages/shared-codec/Cargo.toml": '[package]\nname = "shared-codec"',
      "packages/shared-codec/src/lib.rs": "pub const VALUE: u8 = 1;"
    };
    for (const [file, value] of Object.entries(files)) {
      state.fileSystem.mkdirSync(state.root + "/" + file.slice(0, file.lastIndexOf("/")), {recursive: true});
      state.fileSystem.writeFileSync(state.root + "/" + file, value);
      state.cacheFiles.push(file);
    }
    const options = {...state, workspaces: ["native-rust"]};
    await testWorkspaces(state.root, options);
    expect(state.spawn.mock.calls.map(call => call[1][4])).toEqual(["build", "test:unit"]);
    state.spawn.mockClear();
    state.fileSystem.rmSync(state.root + "/packages/native-rust/dist", {recursive: true});
    expect(await testWorkspaces(state.root, options)).toMatchObject({cacheHits: 1, unitCacheHits: 1});
    expect(state.spawn).not.toHaveBeenCalled();
    expect(state.fileSystem.readFileSync(state.root + "/packages/native-rust/dist/index.js", "utf8")).toBe("built packages/native-rust");

    state.fileSystem.writeFileSync(state.root + "/packages/shared-codec/src/lib.rs", "pub const VALUE: u8 = 2;");
    expect(await testWorkspaces(state.root, options)).toMatchObject({cacheMisses: 1, unitCacheMisses: 1});
    expect(state.spawn.mock.calls.map(call => call[1][4])).toEqual(["build", "test:unit"]);
    state.spawn.mockClear();
    expect(await testWorkspaces(state.root, {...options, cache: false})).toMatchObject({cache: "UNCACHED"});
    expect(state.spawn.mock.calls.map(call => call[1][4])).toEqual(["build", "test:unit"]);

    state.spawn.mockClear();
    manifest.scripts.build += " && node arbitrary.mjs";
    state.fileSystem.writeFileSync(state.root + "/packages/native-rust/package.json", JSON.stringify(manifest));
    await testWorkspaces(state.root, options);
    expect(await testWorkspaces(state.root, options)).toMatchObject({cacheHits: 0, cacheMisses: 0, unitCacheHits: 1});
    expect(state.spawn.mock.calls.map(call => call[1][4])).toEqual(["build", "test:unit", "build"]);
  });

  it("restores every generated Playwright source module from a warm build", async () => {
    const state = fixture();
    const manifestPath = "/repo/packages/alpha/package.json";
    const manifest = JSON.parse(state.fileSystem.readFileSync(manifestPath, "utf8") as string);
    manifest.scripts.build = JSON.parse(readFileSync(new URL("../packages/safe-playwright-cloudflare/package.json", import.meta.url), "utf8")).scripts.build;
    state.fileSystem.writeFileSync(manifestPath, JSON.stringify(manifest));
    const generated = ["run-code-guest", "codegen", "screenshot", "provider"].map(name => `src/browser-${name}.generated.js`);
    const spawn = vi.fn((...args) => {
      const child = state.spawn(...args);
      if (args[1].includes("--workspace=packages/alpha")) {
        for (const name of generated) state.fileSystem.writeFileSync("/repo/packages/alpha/" + name, "generated " + name);
      }
      return child;
    });
    await buildWorkspaces(state.root, { ...state, spawn });
    for (const name of generated) state.fileSystem.rmSync("/repo/packages/alpha/" + name);
    const result = await buildWorkspaces(state.root, { ...state, spawn });
    expect(result).toMatchObject({ cacheHits: 2 });
    expect(spawn).toHaveBeenCalledTimes(2);
    for (const name of generated) expect(state.fileSystem.readFileSync("/repo/packages/alpha/" + name, "utf8")).toBe("generated " + name);
    manifest.scripts.build += " && node arbitrary.mjs";
    state.fileSystem.writeFileSync(manifestPath, JSON.stringify(manifest));
    expect(await buildWorkspaces(state.root, { ...state, spawn })).toMatchObject({ cacheHits: 1, cacheMisses: 0 });
    expect(spawn).toHaveBeenCalledTimes(3);
  });

  it.each(["axial-shading.js", "axial-shading.pdf"])("restores pdftoppm testing artifacts and invalidates edits to %s", async changedFile => {
    const state = fixture();
    const source = new URL("../packages/safe-bash-command-pdftoppm/", import.meta.url);
    const manifest = JSON.parse(readFileSync(new URL("package.json", source), "utf8"));
    const workspace = "/repo/packages/pdftoppm";
    state.fileSystem.mkdirSync(workspace + "/src/testing", { recursive: true });
    state.fileSystem.writeFileSync(workspace + "/package.json", JSON.stringify(manifest));
    state.cacheFiles.push("packages/pdftoppm/package.json");
    const artifacts = readdirSync(new URL("src/testing/", source));
    for (const name of artifacts) {
      state.fileSystem.writeFileSync(workspace + "/src/testing/" + name, readFileSync(new URL("src/testing/" + name, source)));
      state.cacheFiles.push("packages/pdftoppm/src/testing/" + name);
    }
    const spawn = vi.fn((...args) => {
      const child = state.spawn(...args);
      state.fileSystem.mkdirSync(workspace + "/dist/testing", { recursive: true });
      for (const name of artifacts) state.fileSystem.copyFileSync(workspace + "/src/testing/" + name, workspace + "/dist/testing/" + name);
      return child;
    });
    const options = { ...state, spawn, workspace: manifest.name };
    expect(await buildWorkspaces(state.root, options)).toMatchObject({ cacheHits: 0, cacheMisses: 1 });
    state.fileSystem.rmSync(workspace + "/dist", { recursive: true });
    expect(await buildWorkspaces(state.root, options)).toMatchObject({ cacheHits: 1, cacheMisses: 0 });
    for (const name of artifacts) {
      expect(state.fileSystem.readFileSync(workspace + "/dist/testing/" + name)).toEqual(state.fileSystem.readFileSync(workspace + "/src/testing/" + name));
    }
    state.fileSystem.appendFileSync(workspace + "/src/testing/" + changedFile, "\nchanged");
    expect(await buildWorkspaces(state.root, options)).toMatchObject({ cacheHits: 0, cacheMisses: 1 });
    expect(spawn).toHaveBeenCalledTimes(2);
    manifest.scripts.build += " && node arbitrary.mjs";
    state.fileSystem.writeFileSync(workspace + "/package.json", JSON.stringify(manifest));
    expect(await buildWorkspaces(state.root, options)).toMatchObject({ cacheHits: 0, cacheMisses: 0 });
    expect(spawn).toHaveBeenCalledTimes(3);
  });

  it("reports owned process-group context without treating inspection refusal as success", async () => {
    const state = fixture();
    const refusal = Object.assign(new Error("inspection refused"), { code: "EPERM" });
    state.host.kill.mockImplementation(() => { throw refusal; });
    state.spawn.mockImplementation(() => {
      const child = Object.assign(new EventEmitter(), { pid: 9000 });
      queueMicrotask(() => child.emit("close", 0, null));
      return child;
    });
    const diagnostics = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      await expect(buildWorkspaces(state.root, { ...state, cache: false, concurrency: 1 })).rejects.toBe(refusal);
      expect(diagnostics).toHaveBeenCalledWith(expect.stringContaining(`beta: parent PID ${process.pid}, child PID 9000, process group 9000`));
      expect(state.spawn).toHaveBeenCalledTimes(1);
    } finally { diagnostics.mockRestore(); }
  });
  it("exposes explicit uncached execution for both maintained routes", () => {
    expect(parseWorkspaceArguments(["--no-cache"])).toEqual({ mode: "build", cache: false });
    expect(parseWorkspaceArguments(["--test-unit", "--no-cache"]).cache).toBe(false);
  });
  it("propagates fresh verification to build children without changing the parent environment", async () => {
    const state = fixture();
    const environment = Object.freeze({...state.environment});
    await buildWorkspaces(state.root, {...state, environment, cache: false});
    expect(state.spawn).toHaveBeenCalledWith(expect.any(String), expect.any(Array), expect.objectContaining({
      env: expect.objectContaining({POE_CHECK_CACHE: "0"})
    }));
    expect(environment).not.toHaveProperty("POE_CHECK_CACHE");
    state.spawn.mockClear();
    await buildWorkspaces(state.root, {...state, environment});
    expect(state.spawn).toHaveBeenCalledWith(expect.any(String), expect.any(Array), expect.objectContaining({
      env: expect.objectContaining({POE_CHECK_CACHE: "1"})
    }));
  });
  it("restores successful build artifacts without executing npm again", async () => {
    const state = fixture();
    await buildWorkspaces(state.root, state);
    expect(state.spawn).toHaveBeenCalledTimes(2);
    state.fileSystem.rmSync("/repo/packages/alpha/dist", { recursive: true });
    const result = await buildWorkspaces(state.root, state);
    expect(state.spawn).toHaveBeenCalledTimes(2);
    expect(state.fileSystem.readFileSync("/repo/packages/alpha/dist/index.js", "utf8")).toBe("built packages/alpha");
    expect(result).toMatchObject({ builds: 2, cacheHits: 2 });
  });

  it("rebuilds changed dependencies and consumers, and permits explicit uncached execution", async () => {
    const state = fixture();
    await buildWorkspaces(state.root, state);
    state.fileSystem.writeFileSync("/repo/packages/beta/src/index.ts", "changed");
    await buildWorkspaces(state.root, state);
    expect(state.spawn).toHaveBeenCalledTimes(4);
    await buildWorkspaces(state.root, { ...state, cache: false });
    expect(state.spawn).toHaveBeenCalledTimes(6);
  });

  it("caches guarded local bundlers while tracking their implementation and rejecting added commands", async () => {
    const state = fixture();
    const manifestPath = "/repo/packages/beta/package.json";
    const manifest = JSON.parse(state.fileSystem.readFileSync(manifestPath, "utf8") as string);
    manifest.scripts.build = "node ../../scripts/guard-package-dist.mjs && tsc && node scripts/build.mjs";
    state.fileSystem.writeFileSync(manifestPath, JSON.stringify(manifest));
    state.fileSystem.mkdirSync("/repo/packages/beta/scripts", { recursive: true });
    state.fileSystem.writeFileSync("/repo/packages/beta/scripts/build.mjs", "export const revision = 1;");
    state.cacheFiles.push("packages/beta/scripts/build.mjs");
    const options = { ...state, workspace: "beta" };
    expect(await buildWorkspaces(state.root, options)).toMatchObject({ cacheHits: 0, cacheMisses: 1 });
    state.fileSystem.rmSync("/repo/packages/beta/dist", { recursive: true });
    expect(await buildWorkspaces(state.root, options)).toMatchObject({ cacheHits: 1, cacheMisses: 0 });
    expect(state.fileSystem.readFileSync("/repo/packages/beta/dist/index.js", "utf8")).toBe("built packages/beta");
    state.fileSystem.writeFileSync("/repo/packages/beta/scripts/build.mjs", "export const revision = 2;");
    expect(await buildWorkspaces(state.root, options)).toMatchObject({ cacheHits: 0, cacheMisses: 1 });
    manifest.scripts.build += " && node scripts/external.mjs";
    state.fileSystem.writeFileSync(manifestPath, JSON.stringify(manifest));
    expect(await buildWorkspaces(state.root, options)).toMatchObject({ cacheHits: 0, cacheMisses: 0 });
    expect(state.spawn).toHaveBeenCalledTimes(3);
  });

  it("restores generated Intl source artifacts alongside compiled output in a clean checkout", async () => {
    const state = fixture();
    state.fileSystem.writeFileSync("/repo/turbo.json", JSON.stringify({ tasks: {
      build: { dependsOn: ["^build"], outputs: ["dist/**"] },
      "beta#build": { dependsOn: ["^build"], outputs: ["dist/**", "src/intl-data/dist/**"] }
    } }));
    const originalSpawn = state.spawn;
    const spawn = vi.fn((...args) => {
      if (args[1].includes("--workspace=packages/beta")) {
        state.fileSystem.mkdirSync("/repo/packages/beta/src/intl-data/dist", { recursive: true });
        state.fileSystem.writeFileSync("/repo/packages/beta/src/intl-data/dist/numberformat.js", "generated locale data");
      }
      return originalSpawn(...args);
    });
    await buildWorkspaces(state.root, { ...state, spawn });
    state.fileSystem.rmSync("/repo/packages/beta/dist", { recursive: true });
    state.fileSystem.rmSync("/repo/packages/beta/src/intl-data/dist", { recursive: true });
    const result = await buildWorkspaces(state.root, { ...state, spawn });
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ cacheHits: 2 });
    expect(state.fileSystem.readFileSync("/repo/packages/beta/dist/index.js", "utf8")).toBe("built packages/beta");
    expect(state.fileSystem.readFileSync("/repo/packages/beta/src/intl-data/dist/numberformat.js", "utf8")).toBe("generated locale data");
    expect(state.fileSystem.readFileSync("/repo/packages/beta/src/index.ts", "utf8")).toBe("beta");
  });

  it("does not publish a build cache entry when its inputs change during execution", async () => {
    const state = fixture();
    const originalSpawn = state.spawn;
    const spawn = vi.fn((...args) => {
      const child = originalSpawn(...args);
      if (args[1].includes("--workspace=packages/alpha")) state.fileSystem.writeFileSync("/repo/packages/alpha/src/index.ts", "changed during build");
      return child;
    });
    await buildWorkspaces(state.root, { ...state, spawn });
    state.fileSystem.writeFileSync("/repo/packages/alpha/src/index.ts", "alpha");
    await buildWorkspaces(state.root, state);
    expect(state.spawn).toHaveBeenCalledTimes(3);
  });

  it("keeps distinct artifacts for packages in an inferred source import cycle", async () => {
    const state = fixture();
    state.fileSystem.writeFileSync("/repo/packages/beta/src/index.ts", 'export { value } from "alpha";');
    await buildWorkspaces(state.root, state);
    await buildWorkspaces(state.root, state);
    expect(state.fileSystem.readFileSync("/repo/packages/beta/dist/index.js", "utf8")).toBe("built packages/beta");
    expect(state.fileSystem.readFileSync("/repo/packages/alpha/dist/index.js", "utf8")).toBe("built packages/alpha");
  });

  it("runs lifecycle hooks fresh instead of reusing a partial artifact snapshot", async () => {
    const state = fixture();
    state.fileSystem.writeFileSync("/repo/packages/beta/package.json", JSON.stringify({ name: "beta", scripts: { build: "tsc", postbuild: "node extra.mjs" } }));
    await buildWorkspaces(state.root, state);
    await buildWorkspaces(state.root, state);
    expect(state.spawn).toHaveBeenCalledTimes(3);
  });

  it("flushes completed prerequisite build artifacts when a downstream workspace fails", async () => {
    const state = fixture();
    let failAlpha = true;
    const originalSpawn = state.spawn;
    const spawn = vi.fn((command, args, options) => {
      if (failAlpha && args.includes("--workspace=packages/alpha")) {
        const child = new EventEmitter();
        queueMicrotask(() => child.emit("close", 1, null));
        return child;
      }
      return originalSpawn(command, args, options);
    });
    await expect(buildWorkspaces(state.root, { ...state, spawn })).rejects.toThrow();
    expect(spawn).toHaveBeenCalledTimes(2);
    failAlpha = false;
    const result = await buildWorkspaces(state.root, { ...state, spawn });
    expect(spawn).toHaveBeenCalledTimes(3);
    expect(result).toMatchObject({ builds: 2, cacheHits: 1, cacheMisses: 1 });
  });
  it("reads cached build payloads larger than 128MB uncompressed and prunes oldest entries when exceeding maxDirectoryBytes", () => {
    const state = fixture();
    const cache = createCheckCache({
      directory: "/repo/.cache/checks-v1",
      fileSystem: state.fileSystem,
      maxDirectoryBytes: 200_000,
      targetDirectoryBytes: 150_000
    });
    const coldKey = "a".repeat(64);
    const warmKey = "b".repeat(64);
    const newKey = "c".repeat(64);
    cache.write(coldKey, { success: true, payload: "x".repeat(140 * 1024 * 1024) });
    cache.write(warmKey, { success: true, payload: "y".repeat(40 * 1024 * 1024) });
    expect(cache.read(warmKey)?.success).toBe(true);
    cache.write(newKey, { success: true, payload: "z".repeat(40 * 1024 * 1024) });
    expect(cache.read(newKey)?.success).toBe(true);
    expect(cache.read(warmKey)?.success).toBe(true);
    expect(cache.read(coldKey)).toBeNull();
  });

  it("captures and restores generated src/intl-data/dist artifacts for safe-js builds", async () => {
    const state = fixture();
    const safeJsBuildScript = "node ../../scripts/guard-package-dist.mjs && node scripts/numberformat-data.mjs && rm -rf dist && tsc && node scripts/numberformat-data.mjs --copy && node ../../scripts/set-bin-executable.mjs";
    state.fileSystem.writeFileSync(
      "/repo/packages/beta/package.json",
      JSON.stringify({ name: "beta", scripts: { build: safeJsBuildScript } })
    );
    const originalSpawn = state.spawn;
    const spawn = vi.fn((command, args, options) => {
      if (args.includes("--workspace=packages/beta")) {
        state.fileSystem.mkdirSync("/repo/packages/beta/src/intl-data/dist", { recursive: true });
        state.fileSystem.writeFileSync("/repo/packages/beta/src/intl-data/dist/numberformat-engine.js", "export const NumberFormat = {};");
        state.fileSystem.mkdirSync("/repo/packages/beta/dist/intl-data/dist", { recursive: true });
        state.fileSystem.writeFileSync("/repo/packages/beta/dist/intl-data/dist/numberformat-engine.js", "export const NumberFormat = {};");
      }
      return originalSpawn(command, args, options);
    });
    await buildWorkspaces(state.root, { ...state, spawn });
    expect(spawn).toHaveBeenCalledTimes(2);
    state.fileSystem.rmSync("/repo/packages/beta/dist", { recursive: true, force: true });
    state.fileSystem.rmSync("/repo/packages/beta/src/intl-data", { recursive: true, force: true });
    const result = await buildWorkspaces(state.root, { ...state, spawn });
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ builds: 2, cacheHits: 2 });
    expect(
      state.fileSystem.readFileSync("/repo/packages/beta/src/intl-data/dist/numberformat-engine.js", "utf8")
    ).toBe("export const NumberFormat = {};");
  });

  it("writes completed build cache entries immediately before downstream stages finish", async () => {
    const state = fixture();
    const originalSpawn = state.spawn;
    let betaSavedWhileAlphaRunning = false;
    const spawn = vi.fn((command, args, options) => {
      if (args.includes("--workspace=packages/alpha")) {
        const cachedFiles = state.fileSystem.existsSync("/cache")
          ? state.fileSystem.readdirSync("/cache").filter((name: string) => name.endsWith(".json.gz"))
          : [];
        betaSavedWhileAlphaRunning = cachedFiles.length === 1;
      }
      return originalSpawn(command, args, options);
    });
    await buildWorkspaces(state.root, { ...state, spawn });
    expect(betaSavedWhileAlphaRunning).toBe(true);
  });
});
