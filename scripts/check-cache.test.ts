import fs from "node:fs";
import path from "node:path";
import {execFileSync} from "node:child_process";
import { createFsFromVolume, Volume } from "memfs";
import { describe, expect, it, vi } from "vitest";
import { createCheckCache, createTaskFingerprints, prepareBuildCache } from "./check-cache.mjs";

function fixture(root = "/repo") {
  const files = {
    "package-lock.json": "lock", "vitest.config.ts": "config", "tests/setup.ts": "setup",
    "packages/alpha/package.json": '{"name":"alpha"}', "packages/alpha/src/index.ts": "alpha",
    "packages/beta/package.json": '{"name":"beta"}', "packages/beta/src/index.ts": "beta",
    "packages/other/src/index.ts": "other"
  };
  const fileSystem = createFsFromVolume(Volume.fromJSON(Object.fromEntries(
    Object.entries(files).map(([name, content]) => [root + "/" + name, content]))));
  const plan = { root, workspaces: [{ name: "alpha", path: "packages/alpha" }, { name: "beta", path: "packages/beta" }, { name: "other", path: "packages/other" }], edges: [{ from: "alpha", to: "beta" }] };
  return { root, files: Object.keys(files), fileSystem, plan };
}

describe("content-addressed check cache", () => {
  it("preserves compiler input identity when cached outputs already match", () => {
    const state = fixture();
    const root = "/repo/packages/alpha";
    state.fileSystem.mkdirSync(root + "/dist", { recursive: true });
    state.fileSystem.writeFileSync(root + "/dist/index.js", "export const value = 1", { mode: 0o644 });
    const cache = createCheckCache({ directory: "/cache", fileSystem: state.fileSystem });
    const records = cache.capture(root, ["dist/**"]);
    const before = state.fileSystem.statSync(root + "/dist/index.js");
    cache.restore(root, ["dist/**"], records);
    const after = state.fileSystem.statSync(root + "/dist/index.js");
    expect([after.ino, after.mtimeMs, after.ctimeMs]).toEqual([before.ino, before.mtimeMs, before.ctimeMs]);
    state.fileSystem.mkdirSync(root + "/dist/stale-empty");
    cache.restore(root, ["dist/**"], records);
    expect(state.fileSystem.existsSync(root + "/dist/stale-empty")).toBe(false);
  });
  it("reuses keys across checkout paths and invalidates source consumers without invalidating unrelated packages", () => {
    const first = fixture(), second = fixture("/other-checkout");
    const keys = state => createTaskFingerprints(state.plan, { files: state.files, fileSystem: state.fileSystem, environment: {}, runtime: "node-test" });
    const before = keys(first);
    expect(keys(second).get("alpha")).toBe(before.get("alpha"));
    first.fileSystem.writeFileSync("/repo/packages/beta/src/index.ts", "changed");
    const after = keys(first);
    expect(after.get("alpha")).not.toBe(before.get("alpha"));
    expect(after.get("beta")).not.toBe(before.get("beta"));
    expect(after.get("other")).toBe(before.get("other"));
  });

  it.each(["build", "test:unit"])("tracks Cargo path dependencies from core and binding manifests for %s", event => {
    const files: Record<string, string> = {
      "packages/toolcraft-template-rust/package.json": '{"name":"toolcraft-template-rust"}',
      "packages/toolcraft-template-rust/Cargo.toml": '[dependencies]\nmcp-protocol-rust = { path = "../mcp-protocol-rust" }',
      "packages/toolcraft-template-rust/src/lib.rs": "pub const TEMPLATE: u8 = 1;",
      "packages/toolcraft-template-rust/bindings/Cargo.toml": '[dependencies]\ncore = { path = ".." }\nbinding = { path = "../../binding-helper" }',
      "packages/mcp-protocol-rust/Cargo.toml": '[dependencies]\ncodec = { path = "../shared-codec" }',
      "packages/mcp-protocol-rust/src/lib.rs": "pub const PROTOCOL: u8 = 1;",
      "packages/shared-codec/Cargo.toml": '[package]\nname = "shared-codec"',
      "packages/shared-codec/src/lib.rs": "pub const CODEC: u8 = 1;",
      "packages/binding-helper/Cargo.toml": '[build-dependencies]\ncodegen = { path = "../codegen" }\n[dev-dependencies]\nfixtures = { path = "../fixtures" }\n[target.\'cfg(unix)\'.dependencies]\nhost = { path = "../host" }',
      "packages/binding-helper/src/lib.rs": "pub const BINDING: u8 = 1;",
      "packages/codegen/Cargo.toml": '[package]\nname = "codegen"',
      "packages/codegen/src/lib.rs": "pub const CODEGEN: u8 = 1;",
      "packages/fixtures/Cargo.toml": '[package]\nname = "fixtures"',
      "packages/fixtures/src/lib.rs": "pub const FIXTURE: u8 = 1;",
      "packages/host/Cargo.toml": '[package]\nname = "host"',
      "packages/host/src/lib.rs": "pub const HOST: u8 = 1;",
      "packages/unrelated/package.json": '{"name":"unrelated"}',
      "packages/unrelated/Cargo.toml": '[package]\nname = "unrelated"',
      "packages/unrelated/src/lib.rs": "pub const UNRELATED: u8 = 1;",
      "packages/unrelated/src/index.ts": "unrelated"
    };
    const fileSystem = createFsFromVolume(Volume.fromJSON(Object.fromEntries(
      Object.entries(files).map(([file, contents]) => ["/repo/" + file, contents]))));
    const plan = {root: "/repo", workspaces: [
      {name: "toolcraft-template-rust", path: "packages/toolcraft-template-rust"},
      {name: "unrelated", path: "packages/unrelated"}
    ], edges: []};
    const keys = () => createTaskFingerprints(plan, {files: Object.keys(files), fileSystem, event, environment: {}, runtime: "node-test"});
    const before = keys();
    expect(before.size).toBe(2);
    for (const dependency of ["mcp-protocol-rust", "shared-codec", "binding-helper", "codegen", "fixtures", "host"]) {
      const file = "packages/" + dependency + "/src/lib.rs";
      fileSystem.writeFileSync("/repo/" + file, files[file] + "\npub const CHANGED: bool = true;");
      const after = keys();
      expect(after.get("toolcraft-template-rust"), dependency).not.toBe(before.get("toolcraft-template-rust"));
      expect(after.get("unrelated"), dependency).toBe(before.get("unrelated"));
      fileSystem.writeFileSync("/repo/" + file, files[file]);
    }
    for (const file of ["packages/mcp-protocol-rust/Cargo.toml", "packages/shared-codec/Cargo.toml", "packages/toolcraft-template-rust/bindings/Cargo.toml"]) {
      fileSystem.writeFileSync("/repo/" + file, files[file] + "\n# changed manifest");
      expect(keys().get("toolcraft-template-rust"), file).not.toBe(before.get("toolcraft-template-rust"));
      fileSystem.writeFileSync("/repo/" + file, files[file]);
    }
    fileSystem.writeFileSync("/repo/packages/unrelated/src/lib.rs", "pub const UNRELATED: u8 = 2;");
    expect(keys().get("toolcraft-template-rust")).toBe(before.get("toolcraft-template-rust"));
    const relocated = createFsFromVolume(Volume.fromJSON(Object.fromEntries(
      Object.entries(files).map(([file, contents]) => ["/other-checkout/" + file, contents]))));
    expect(createTaskFingerprints({...plan, root: "/other-checkout"}, {
      files: Object.keys(files), fileSystem: relocated, event, environment: {}, runtime: "node-test"
    }).get("toolcraft-template-rust")).toBe(before.get("toolcraft-template-rust"));
  });

  it.each([
    '[dependencies]\nshared = { workspace = true }',
    '[workspace]\nmembers = ["member"]',
    '[patch.crates-io]\nshared = { path = "../shared" }',
    '[dependencies]\nshared = { path = "../../../outside" }',
    '[dependencies]\nshared = { path = "../missing" }'
  ])("declines cache reuse when Cargo path ownership cannot be resolved: %s", manifest => {
    const state = fixture();
    state.fileSystem.writeFileSync("/repo/packages/beta/Cargo.toml", manifest);
    for (const event of ["build", "test:unit"]) {
      const keys = createTaskFingerprints(state.plan, {
        files: [...state.files, "packages/beta/Cargo.toml"], fileSystem: state.fileSystem, environment: {}, runtime: "node-test", event
      });
      expect(keys.has("alpha")).toBe(false);
      expect(keys.has("beta")).toBe(false);
      expect(keys.has("other")).toBe(true);
    }
  });

  it.each(["build", "test:unit"])("includes declared root inputs in %s dependency fingerprints", event => {
    const state = fixture();
    const native = "packages/native/src/lib.rs";
    const ignored = "packages/native/notes.md";
    state.fileSystem.mkdirSync("/repo/packages/native/src", {recursive: true});
    state.fileSystem.writeFileSync("/repo/" + native, "first native implementation");
    state.fileSystem.writeFileSync("/repo/" + ignored, "notes");
    state.fileSystem.writeFileSync("/repo/turbo.json", JSON.stringify({tasks: {
      build: {},
      "beta#build": {inputs: ["$TURBO_DEFAULT$", "$TURBO_ROOT$/packages/native/src/**"]}
    }}));
    const files = [...state.files, "turbo.json", native, ignored];
    const keys = () => createTaskFingerprints(state.plan, {files, fileSystem: state.fileSystem, environment: {}, runtime: "node-test", event});
    const before = keys();
    if (typeof path.matchesGlob !== "function") {
      expect(before.has("alpha")).toBe(false);
      expect(before.has("beta")).toBe(false);
      expect(before.has("other")).toBe(true);
      return;
    }
    state.fileSystem.writeFileSync("/repo/" + ignored, "unrelated notes changed");
    expect(keys().get("alpha")).toBe(before.get("alpha"));
    state.fileSystem.writeFileSync("/repo/" + native, "second native implementation");
    const after = keys();
    expect(after.get("beta")).not.toBe(before.get("beta"));
    expect(after.get("alpha")).not.toBe(before.get("alpha"));
    expect(after.get("other")).toBe(before.get("other"));
  });

  it.each(["build", "test:unit"])("invalidates %s when a declared global helper changes", event => {
    const state = fixture();
    state.fileSystem.mkdirSync("/repo/scripts");
    state.fileSystem.writeFileSync("/repo/scripts/compiler.mjs", "first compiler");
    state.fileSystem.writeFileSync("/repo/turbo.json", JSON.stringify({
      globalDependencies: ["scripts/*.mjs"], tasks: { build: {} }
    }));
    const keys = () => createTaskFingerprints(state.plan, {
      files: [...state.files, "turbo.json", "scripts/compiler.mjs"], fileSystem: state.fileSystem,
      environment: {}, runtime: "node-test", event
    });
    const before = keys();
    state.fileSystem.writeFileSync("/repo/scripts/compiler.mjs", "second compiler");
    for (const [name, fingerprint] of keys()) expect(fingerprint).not.toBe(before.get(name));
    expect(before.size).toBe(3);
  });

  it.each(["build", "test:unit"])("includes declared build environment in %s dependency fingerprints", event => {
    const state = fixture();
    state.fileSystem.writeFileSync("/repo/turbo.json", JSON.stringify({ tasks: {
      build: {}, "beta#build": { env: ["NATIVE_HEADERS"] }
    } }));
    const keys = (environment: Record<string, string>) => createTaskFingerprints(state.plan, {
      files: [...state.files, "turbo.json"], fileSystem: state.fileSystem, environment, runtime: "node-test", event
    });
    const before = keys({ NATIVE_HEADERS: "/first" });
    for (const environment of [{ NATIVE_HEADERS: "/second" }, {}]) {
      const after = keys(environment);
      expect(after.get("beta")).not.toBe(before.get("beta"));
      expect(after.get("alpha")).not.toBe(before.get("alpha"));
      expect(after.get("other")).toBe(before.get("other"));
    }
  });

  it("avoids caching declared root inputs when the Node glob matcher is unavailable", () => {
    const state = fixture();
    state.fileSystem.writeFileSync("/repo/turbo.json", JSON.stringify({tasks: {
      build: {}, "beta#build": {inputs: ["$TURBO_ROOT$/packages/native/src/**"]}
    }}));
    const descriptor = Object.getOwnPropertyDescriptor(path, "matchesGlob");
    Object.defineProperty(path, "matchesGlob", {value: undefined, configurable: true});
    try {
      const keys = createTaskFingerprints(state.plan, {files: [...state.files, "turbo.json"], fileSystem: state.fileSystem, event: "build"});
      expect(keys.has("alpha")).toBe(false);
      expect(keys.has("beta")).toBe(false);
      expect(keys.has("other")).toBe(true);
    } finally {
      if (descriptor) Object.defineProperty(path, "matchesGlob", descriptor);
      else Reflect.deleteProperty(path, "matchesGlob");
    }
  });

  it("discovers untracked files in declared external source directories", () => {
    const scratch = path.resolve(".work");
    fs.mkdirSync(scratch, {recursive: true});
    const root = fs.mkdtempSync(path.join(scratch, "cache-native-"));
    try {
      fs.mkdirSync(path.join(root, "packages/consumer/src"), {recursive: true});
      fs.mkdirSync(path.join(root, "packages/native/src"), {recursive: true});
      const configuration = {tasks: {build: {}, "consumer#build": {inputs: ["$TURBO_ROOT$/packages/native/src/**"]}}};
      fs.writeFileSync(path.join(root, "turbo.json"), JSON.stringify(configuration));
      fs.writeFileSync(path.join(root, "packages/consumer/src/index.ts"), "consumer");
      const source = path.join(root, "packages/native/src/lib.rs");
      fs.writeFileSync(source, "first");
      execFileSync("git", ["init", "--quiet", root]);
      execFileSync("git", ["-C", root, "add", "turbo.json", "packages/consumer"]);
      const plan = {root, configuration, workspaces: [{name: "consumer", path: "packages/consumer"}], edges: []};
      const key = () => createTaskFingerprints(plan, {event: "build", runtime: "node-test"}).get("consumer");
      const first = key();
      fs.writeFileSync(source, "second");
      if (typeof path.matchesGlob === "function") expect(key()).not.toBe(first);
      else {expect(first).toBeUndefined(); expect(key()).toBeUndefined();}
    } finally {fs.rmSync(root, {recursive: true});}
  });

  it("normalizes npm checkout bin paths while retaining external PATH identity", () => {
    const first = fixture(), second = fixture("/other-checkout");
    const key = (state, external = "/usr/bin") => createTaskFingerprints(state.plan, {
      files: state.files, fileSystem: state.fileSystem, runtime: "node-test",
      environment: { PATH: state.root + "/packages/alpha/node_modules/.bin:" + state.root + "/node_modules/.bin:" + external }
    }).get("alpha");
    expect(key(second)).toBe(key(first));
    expect(key(second, "/different/bin")).not.toBe(key(first));
  });

  it("includes untracked files, deletions, shared setup, runtime and relevant environment", () => {
    const state = fixture();
    const key = (options = {}) => createTaskFingerprints(state.plan, { files: state.files, fileSystem: state.fileSystem, environment: {}, runtime: "node-test", ...options }).get("alpha");
    const before = key();
    expect(key({ runtime: "different-node" })).not.toBe(before);
    expect(key({ environment: { TZ: "UTC" } })).not.toBe(before);
    expect(key({ environment: { PWD: "/elsewhere", npm_package_name: "different" } })).toBe(before);
    expect(key({ environment: { GITHUB_RUN_ID: "new-run", GITHUB_SHA: "new-head", RUNNER_TRACKING_ID: "new-process", CODEX_THREAD_ID: "new-session", INVOCATION_ID: "vm-uuid-1", JOURNAL_STREAM: "8:99999", SYSTEMD_EXEC_PID: "1234", TMUX_PANE: "%2", SSH_CONNECTION: "1.2.3.4" } })).toBe(before);
    state.fileSystem.writeFileSync("/repo/tests/setup.ts", "new setup");
    expect(key()).not.toBe(before);
    state.fileSystem.writeFileSync("/repo/tests/setup.ts", "setup");
    state.fileSystem.unlinkSync("/repo/packages/beta/src/index.ts");
    expect(key()).not.toBe(before);
    state.fileSystem.writeFileSync("/repo/packages/beta/src/index.ts", "beta");
    state.fileSystem.writeFileSync("/repo/packages/alpha/src/new.ts", "new");
    expect(key({ files: [...state.files, "packages/alpha/src/new.ts"] })).not.toBe(before);
  });

  it("includes source imports missing from manifests, including relative imports and dependency cycles", () => {
    const state = fixture();
    state.fileSystem.writeFileSync("/repo/packages/alpha/src/index.ts", 'export { value } from "other";');
    state.fileSystem.writeFileSync("/repo/packages/other/src/index.ts", 'export { value } from "../../alpha/src/index.js";');
    const keys = () => createTaskFingerprints(state.plan, { files: state.files, fileSystem: state.fileSystem, environment: {}, runtime: "node-test" });
    const before = keys();
    expect(before.get("alpha")).not.toBe(before.get("other"));
    state.fileSystem.writeFileSync("/repo/packages/other/src/index.ts", 'export { value } from "../../alpha/src/index.js"; export const changed = true;');
    expect(keys().get("alpha")).not.toBe(before.get("alpha"));
    expect(keys().get("beta")).toBe(before.get("beta"));
  });

  it("does not read unrelated package payloads when fingerprinting selected workspaces", () => {
    const state = fixture();
    const read = state.fileSystem.readFileSync.bind(state.fileSystem);
    const observed: string[] = [];
    state.fileSystem.readFileSync = ((filename, ...args) => {
      observed.push(String(filename));
      return read(filename, ...args);
    }) as typeof state.fileSystem.readFileSync;
    const keys = createTaskFingerprints(state.plan, { files: state.files, fileSystem: state.fileSystem, environment: {}, runtime: "node-test", selected: ["alpha"] });
    expect(keys.has("alpha")).toBe(true);
    expect(keys.has("other")).toBe(false);
    expect(observed.some(filename => filename.includes("/packages/other/"))).toBe(false);
  });

  it("hashes a shared imported JSON asset without reading the owning package's unrelated source", () => {
    const state = fixture();
    state.fileSystem.writeFileSync("/repo/vitest.config.ts", 'import config from "./packages/other/quarantine.json";');
    state.fileSystem.writeFileSync("/repo/packages/other/quarantine.json", "[]");
    const files = [...state.files, "packages/other/quarantine.json"];
    const read = state.fileSystem.readFileSync.bind(state.fileSystem);
    const observed: string[] = [];
    const fileSystem = { ...state.fileSystem, readFileSync(filename, ...args) { observed.push(String(filename)); return read(filename, ...args); } };
    const key = () => createTaskFingerprints(state.plan, { files, fileSystem, environment: {}, runtime: "node-test", selected: ["alpha"] }).get("alpha");
    const before = key();
    expect(observed).not.toContain("/repo/packages/other/src/index.ts");
    state.fileSystem.writeFileSync("/repo/packages/other/quarantine.json", '["excluded.test.ts"]');
    expect(key()).not.toBe(before);
  });

  it("uses the same package key when other packages are selected in the same batch", () => {
    const state = fixture();
    state.fileSystem.writeFileSync("/repo/packages/other/data.json", "[]");
    state.fileSystem.writeFileSync("/repo/packages/other/src/index.ts", 'import data from "../data.json";');
    const options = { files: [...state.files, "packages/other/data.json"], fileSystem: state.fileSystem, environment: {}, runtime: "node-test" };
    const alone = createTaskFingerprints(state.plan, { ...options, selected: ["alpha"] });
    const batch = createTaskFingerprints(state.plan, { ...options, selected: ["other", "alpha"] });
    expect(batch.get("alpha")).toBe(alone.get("alpha"));
  });

  it("invalidates changes to the contents of symbolic link inputs", () => {
    const state = fixture();
    state.fileSystem.writeFileSync("/repo/shared.ts", "before");
    state.fileSystem.unlinkSync("/repo/packages/beta/src/index.ts");
    state.fileSystem.symlinkSync("../../../shared.ts", "/repo/packages/beta/src/index.ts");
    const key = () => createTaskFingerprints(state.plan, { files: state.files, fileSystem: state.fileSystem, environment: {}, runtime: "node-test" }).get("alpha");
    const before = key();
    state.fileSystem.writeFileSync("/repo/shared.ts", "after");
    expect(key()).not.toBe(before);
  });

  it.each(["test", "spec", "schema-test"])("keeps .%s.ts edits out of build and consumer test fingerprints", kind => {
    const state = fixture();
    const file = `packages/beta/src/index.${kind}.ts`;
    state.files.push(file);
    state.fileSystem.writeFileSync("/repo/" + file, "first test");
    const keys = event => createTaskFingerprints(state.plan, {
      files: state.files, fileSystem: state.fileSystem, environment: {}, runtime: "node-test", event
    });
    const build = keys("build"), tests = keys("test:unit");
    state.fileSystem.writeFileSync("/repo/" + file, "changed test");
    expect(keys("build")).toEqual(build);
    expect(keys("test:unit").get("alpha")).toBe(tests.get("alpha"));
    expect(keys("test:unit").get("beta")).not.toBe(tests.get("beta"));
  });

  it("keeps build fingerprints independent of unit test source and setup", () => {
    const state = fixture();
    const key = () => createTaskFingerprints(state.plan, { files: state.files, fileSystem: state.fileSystem, environment: {}, runtime: "node-test", event: "build" }).get("alpha");
    const before = key();
    state.fileSystem.writeFileSync("/repo/tests/setup.ts", "changed");
    expect(key()).toBe(before);
    state.fileSystem.writeFileSync("/repo/tsconfig.json", "changed compiler configuration");
    expect(createTaskFingerprints(state.plan, { files: [...state.files, "tsconfig.json"], fileSystem: state.fileSystem, environment: {}, runtime: "node-test", event: "build" }).get("alpha")).not.toBe(before);
  });

  it("includes root source imported by a workspace build without changing batch identity", () => {
    const state = fixture();
    state.fileSystem.writeFileSync("/repo/helper.ts", "export const value = 1;");
    state.fileSystem.writeFileSync("/repo/packages/alpha/src/index.ts", 'import { value } from "../../../helper.js";');
    const options = { files: [...state.files, "helper.ts"], fileSystem: state.fileSystem, environment: {}, runtime: "node-test", event: "build" };
    const key = () => createTaskFingerprints(state.plan, { ...options, selected: ["alpha"] }).get("alpha");
    const before = key();
    expect(createTaskFingerprints(state.plan, { ...options, selected: ["other", "alpha"] }).get("alpha")).toBe(before);
    state.fileSystem.writeFileSync("/repo/helper.ts", "export const value = 2;");
    expect(key()).not.toBe(before);
  });

  it("runs tasks fresh when a dependency contains a directory link", () => {
    const state = fixture();
    state.fileSystem.mkdirSync("/external", { recursive: true });
    state.fileSystem.symlinkSync("/external", "/repo/packages/beta/fixtures");
    const keys = createTaskFingerprints(state.plan, { files: [...state.files, "packages/beta/fixtures"], fileSystem: state.fileSystem, environment: {}, runtime: "node-test" });
    expect(keys.has("alpha")).toBe(false);
    expect(keys.has("beta")).toBe(false);
    expect(keys.has("other")).toBe(true);
  });

  it("does not remove outputs before rejecting a symbolic-link ancestor", () => {
    const state = fixture();
    state.fileSystem.mkdirSync("/copy", { recursive: true });
    state.fileSystem.mkdirSync("/foreign", { recursive: true });
    state.fileSystem.writeFileSync("/foreign/keep.js", "keep");
    state.fileSystem.symlinkSync("/foreign", "/copy/dist");
    const cache = createCheckCache({ directory: "/cache", fileSystem: state.fileSystem });
    expect(() => cache.restore("/copy", ["dist/**"], [{ path: "dist/index.js", bytes: "", mode: 0o644 }])).toThrow();
    expect(state.fileSystem.readFileSync("/foreign/keep.js", "utf8")).toBe("keep");
  });

  it("records successful task results atomically and treats corrupt records as misses", () => {
    const state = fixture();
    const cache = createCheckCache({ directory: "/cache", fileSystem: state.fileSystem });
    expect(cache.read("a".repeat(64))).toBeNull();
    cache.write("a".repeat(64), { success: true, durationMs: 21 });
    expect(cache.read("a".repeat(64))).toEqual({ success: true, durationMs: 21 });
    state.fileSystem.writeFileSync("/cache/" + "a".repeat(64) + ".json.gz", "broken");
    expect(cache.read("a".repeat(64))).toBeNull();
    expect(() => cache.write("../escape", {})).toThrow();
  });

  it("leaves oversized successful builds uncached and still caches later tasks", () => {
    const state = fixture();
    const cache = createCheckCache({ directory: "/cache", fileSystem: state.fileSystem });
    const stringify = vi.spyOn(JSON, "stringify").mockImplementationOnce(() => {
      throw new RangeError("Invalid string length");
    });
    try {
      expect(() => cache.write("a".repeat(64), { success: true, outputs: [] })).not.toThrow();
    } finally {
      stringify.mockRestore();
    }
    expect(cache.read("a".repeat(64))).toBeNull();
    expect(state.fileSystem.readdirSync("/cache")).toEqual([]);
    cache.write("b".repeat(64), { success: true, durationMs: 12 });
    expect(cache.read("b".repeat(64))).toEqual({ success: true, durationMs: 12 });
    const circular: { self?: unknown } = {};
    circular.self = circular;
    expect(() => cache.write("c".repeat(64), circular)).toThrow(TypeError);
  });

  it("restores build outputs and permissions into another checkout and removes stale outputs", () => {
    const state = fixture();
    state.fileSystem.mkdirSync("/repo/packages/alpha/dist", { recursive: true });
    state.fileSystem.writeFileSync("/repo/packages/alpha/dist/index.js", "built", { mode: 0o755 });
    const cache = createCheckCache({ directory: "/cache", fileSystem: state.fileSystem });
    const outputs = cache.capture("/repo/packages/alpha", ["dist/**"]);
    state.fileSystem.mkdirSync("/copy/dist", { recursive: true });
    state.fileSystem.writeFileSync("/copy/dist/stale.js", "stale");
    cache.restore("/copy", ["dist/**"], outputs);
    expect(state.fileSystem.readFileSync("/copy/dist/index.js", "utf8")).toBe("built");
    expect(state.fileSystem.statSync("/copy/dist/index.js").mode & 0o777).toBe(0o755);
    expect(state.fileSystem.existsSync("/copy/dist/stale.js")).toBe(false);
    expect(() => cache.restore("/copy", ["dist/**"], [{ path: "../escape", bytes: "", mode: 0o644 }])).toThrow();
  });
  it("keeps workspace unit test fingerprints unaffected by unimported root source or test edits", () => {
    const state = fixture();
    state.fileSystem.mkdirSync("/repo/src", { recursive: true });
    state.fileSystem.writeFileSync("/repo/src/unrelated-cli.ts", "export const cli = 1;");
    state.fileSystem.writeFileSync("/repo/tests/unrelated.test.ts", "export const test = 1;");
    const files = [...state.files, "src/unrelated-cli.ts", "tests/unrelated.test.ts"];
    const key = () => createTaskFingerprints(state.plan, { files, fileSystem: state.fileSystem, environment: {}, runtime: "node-test", event: "test:unit" }).get("alpha");
    const before = key();
    state.fileSystem.writeFileSync("/repo/src/unrelated-cli.ts", "export const cli = 2;");
    state.fileSystem.writeFileSync("/repo/tests/unrelated.test.ts", "export const test = 2;");
    expect(key()).toBe(before);
    state.fileSystem.writeFileSync("/repo/tests/setup.ts", "changed global setup");
    expect(key()).not.toBe(before);
  });

  it.each(["EACCES", "EPERM", "EROFS"].flatMap(code =>
    ["mkdirSync", "writeFileSync", "renameSync"].map(operation => ({ code, operation }))
  ))("reads primary entries and reuses fallback writes after $code from $operation", ({ code, operation }) => {
    const state = fixture();
    const primaryCache = createCheckCache({ directory: "/cache", fileSystem: state.fileSystem });
    primaryCache.write("a".repeat(64), { success: true, durationMs: 12 });
    const original = state.fileSystem[operation].bind(state.fileSystem);
    const blocked = vi.spyOn(state.fileSystem, operation).mockImplementation((target, ...args) => {
      if (String(target).startsWith("/cache")) throw Object.assign(new Error("read-only cache"), { code });
      return original(target, ...args);
    });
    const options = { directory: "/cache", fallbackDirectory: "/fallback", fileSystem: state.fileSystem };
    const sharedCache = createCheckCache(options);
    expect(sharedCache.read("a".repeat(64))).toEqual({ success: true, durationMs: 12 });
    sharedCache.write("b".repeat(64), { success: true, durationMs: 34 });
    expect(sharedCache.read("b".repeat(64))).toEqual({ success: true, durationMs: 34 });
    blocked.mockClear();
    sharedCache.write("c".repeat(64), { success: true, durationMs: 56 });
    expect(blocked.mock.calls.every(([target]) => String(target).startsWith("/fallback"))).toBe(true);
    expect(state.fileSystem.readdirSync("/cache")).toEqual(["a".repeat(64) + ".json.gz"]);
    const reopened = createCheckCache(options);
    expect(reopened.read("a".repeat(64))).toEqual({ success: true, durationMs: 12 });
    expect(reopened.read("b".repeat(64))).toEqual({ success: true, durationMs: 34 });
    expect(reopened.read("c".repeat(64))).toEqual({ success: true, durationMs: 56 });
  });

  it("keeps workspace fingerprints stable across root package.json exports/files changes while invalidating on dependency changes", () => {
    const state = fixture();
    state.fileSystem.writeFileSync("/repo/package.json", JSON.stringify({
      name: "poe-code",
      type: "module",
      workspaces: ["packages/*"],
      exports: { ".": "./dist/index.js" },
      files: ["dist"],
      dependencies: { semver: "^7.0.0" }
    }));
    const files = [...state.files, "package.json"];
    const key = () => createTaskFingerprints(state.plan, { files, fileSystem: state.fileSystem, environment: {}, runtime: "node-test", event: "build" }).get("alpha");
    const before = key();
    state.fileSystem.writeFileSync("/repo/package.json", JSON.stringify({
      name: "poe-code",
      type: "module",
      workspaces: ["packages/*"],
      exports: { ".": "./dist/index.js", "./extra": "./dist/extra.js" },
      files: ["dist", "!**/*.js.map"],
      dependencies: { semver: "^7.0.0" }
    }));
    expect(key()).toBe(before);
    state.fileSystem.writeFileSync("/repo/package.json", JSON.stringify({
      name: "poe-code",
      type: "module",
      workspaces: ["packages/*"],
      exports: { ".": "./dist/index.js", "./extra": "./dist/extra.js" },
      files: ["dist", "!**/*.js.map"],
      dependencies: { semver: "^7.6.0" }
    }));
    expect(key()).not.toBe(before);
  });

  it("keeps workspace fingerprints stable across workspace-only entries in package.json and package-lock.json while invalidating on external package updates", () => {
    const state = fixture();
    state.fileSystem.writeFileSync("/repo/package.json", JSON.stringify({
      name: "poe-code",
      type: "module",
      workspaces: ["packages/*"],
      dependencies: { semver: "^7.0.0" },
      devDependencies: { "@poe-code/beta": "0.0.1" }
    }));
    state.fileSystem.writeFileSync("/repo/package-lock.json", JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { dependencies: { semver: "^7.0.0" }, devDependencies: { "@poe-code/beta": "0.0.1" } },
        "packages/alpha": { name: "alpha", version: "0.0.1" },
        "packages/beta": { name: "beta", version: "0.0.1" },
        "node_modules/@poe-code/beta": { resolved: "packages/beta", link: true },
        "node_modules/semver": { version: "7.5.4", resolved: "https://registry.npmjs.org/semver/-/semver-7.5.4.tgz", integrity: "sha512-1" }
      }
    }));
    const files = [...state.files, "package.json"];
    const key = () => createTaskFingerprints(state.plan, { files, fileSystem: state.fileSystem, environment: {}, runtime: "node-test", event: "build" }).get("alpha");
    const before = key();

    state.fileSystem.writeFileSync("/repo/package.json", JSON.stringify({
      name: "poe-code",
      type: "module",
      workspaces: ["packages/*"],
      dependencies: { semver: "^7.0.0" },
      devDependencies: { "@poe-code/beta": "0.0.1", "@poe-code/other": "0.0.1" }
    }));
    state.fileSystem.writeFileSync("/repo/package-lock.json", JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { dependencies: { semver: "^7.0.0" }, devDependencies: { "@poe-code/other": "0.0.1", "@poe-code/beta": "0.0.1" } },
        "packages/other": { name: "other", version: "0.0.1" },
        "packages/alpha": { name: "alpha", version: "0.0.1" },
        "packages/beta": { name: "beta", version: "0.0.1" },
        "node_modules/@poe-code/other": { resolved: "packages/other", link: true },
        "node_modules/@poe-code/beta": { resolved: "packages/beta", link: true },
        "node_modules/semver": { version: "7.5.4", resolved: "https://registry.npmjs.org/semver/-/semver-7.5.4.tgz", integrity: "sha512-1" }
      }
    }));
    expect(key()).toBe(before);

    state.fileSystem.writeFileSync("/repo/package-lock.json", JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "node_modules/semver": { version: "7.6.0", resolved: "https://registry.npmjs.org/semver/-/semver-7.6.0.tgz", integrity: "sha512-2" }
      }
    }));
    expect(key()).not.toBe(before);
  });
  it("scopes turbo.json task overrides per workspace so unrelated workspace entries do not invalidate other packages", () => {
    const state = fixture();
    state.fileSystem.writeFileSync("/repo/turbo.json", JSON.stringify({
      tasks: {
        build: { dependsOn: ["^build"], outputs: ["dist/**"] },
        "test:unit": { dependsOn: ["^build"] },
        "alpha#test:unit": { dependsOn: ["build"] }
      }
    }));
    const files = [...state.files, "turbo.json"];
    const key = (name = "alpha", event = "test:unit") =>
      createTaskFingerprints(state.plan, { files, fileSystem: state.fileSystem, environment: {}, runtime: "node-test", event }).get(name);
    const alphaBefore = key("alpha");
    const betaBefore = key("beta");

    state.fileSystem.writeFileSync("/repo/turbo.json", JSON.stringify({
      tasks: {
        build: { dependsOn: ["^build"], outputs: ["dist/**"] },
        "test:unit": { dependsOn: ["^build"] },
        "alpha#test:unit": { dependsOn: ["build"] },
        "other#test:unit": { dependsOn: ["^build"], outputs: [] }
      }
    }));
    expect(key("alpha")).toBe(alphaBefore);
    expect(key("beta")).toBe(betaBefore);

    state.fileSystem.writeFileSync("/repo/turbo.json", JSON.stringify({
      tasks: {
        build: { dependsOn: ["^build"], outputs: ["dist/**"] },
        "test:unit": { dependsOn: ["^build"] },
        "alpha#test:unit": { dependsOn: ["^build"], inputs: ["src/**"] },
        "other#test:unit": { dependsOn: ["^build"], outputs: [] }
      }
    }));
    expect(key("alpha")).not.toBe(alphaBefore);
    expect(key("beta")).toBe(betaBefore);
  });

  it.each(["", "/pinned/fuse3"])("keeps SafeFS native builds fresh for external FUSE headers %j while other builds remain cached", headers => {
    const state = fixture();
    const stages = [
      { name: "@poe-code/safe-fs", path: "packages/alpha", event: "build", manifest: {
        name: "@poe-code/safe-fs", scripts: { build: "node ../../scripts/guard-package-dist.mjs && tsc -p tsconfig.json && node scripts/native-assets.mjs" }
      } },
      { name: "beta", path: "packages/beta", event: "build", manifest: { name: "beta", scripts: { build: "tsc" } } }
    ];
    for (const stage of stages) {
      state.fileSystem.writeFileSync(state.root + "/" + stage.path + "/package.json", JSON.stringify(stage.manifest));
      state.fileSystem.mkdirSync(state.root + "/" + stage.path + "/dist", { recursive: true });
      state.fileSystem.writeFileSync(state.root + "/" + stage.path + "/dist/index.js", "export {};");
    }
    const plan = { ...state.plan, edges: [], workspaces: stages,
      configuration: { tasks: { build: { outputs: ["dist/**"] } } } };
    const cacheStore = createCheckCache({ directory: "/cache", fileSystem: state.fileSystem });
    const options = { cacheStore, cacheFiles: state.files, fileSystem: state.fileSystem };
    const system = prepareBuildCache(plan, stages, { ...options, environment: {} });
    for (const stage of stages) {
      system.save(stage, 1);
      expect(system.restore(stage)).toBe(true);
    }
    const external = prepareBuildCache(plan, stages, { ...options, environment: { SAFE_FS_FUSE_HEADERS: headers } });
    const write = vi.spyOn(cacheStore, "write");
    expect(external.restore(stages[0])).toBe(false);
    external.save(stages[0], 1);
    expect(write).not.toHaveBeenCalled();
    expect(external.restore(stages[1])).toBe(true);
    expect(system.restore(stages[0])).toBe(true);
  });

  it("treats cached safe-bash build records without aggregate opt-in and browser outputs as cache misses", () => {
    const state = fixture();
    const buildScript = "node ../../scripts/guard-package-dist.mjs && rm -rf dist/opt-in && node scripts/build-optional-cli.mjs";
    const stage = {
      name: "alpha",
      path: "packages/alpha",
      event: "build",
      manifest: { name: "alpha", scripts: { build: buildScript } }
    };
    const plan = {
      ...state.plan,
      configuration: { tasks: { build: { outputs: ["dist/**"] } } },
      workspaces: [{ name: "alpha", path: "packages/alpha", manifest: stage.manifest }, ...state.plan.workspaces.slice(1)]
    };
    const cacheStore = createCheckCache({ directory: "/cache", fileSystem: state.fileSystem });
    state.fileSystem.mkdirSync("/repo/packages/alpha/dist", { recursive: true });
    state.fileSystem.writeFileSync("/repo/packages/alpha/dist/index.js", "export {};");
    const first = prepareBuildCache(plan, [stage], { cacheStore, cacheFiles: state.files, environment: {}, fileSystem: state.fileSystem });
    first.save(stage, 100);
    expect(first.restore(stage)).toBe(false);
    state.fileSystem.mkdirSync("/repo/packages/alpha/dist/opt-in/entrypoints", { recursive: true });
    state.fileSystem.writeFileSync("/repo/packages/alpha/dist/opt-in/entrypoints/shuf.d.ts", "export {};");
    state.fileSystem.mkdirSync("/repo/packages/alpha/dist/browser", { recursive: true });
    state.fileSystem.writeFileSync("/repo/packages/alpha/dist/browser/index.js", "export {};");
    first.save(stage, 100);
    expect(first.restore(stage)).toBe(true);
  });
});
