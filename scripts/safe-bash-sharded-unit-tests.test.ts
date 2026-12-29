import { createFsFromVolume, Volume } from "memfs";
import { describe, expect, it } from "vitest";
import {
  computeSafeBashShardKeys,
  partitionSafeBashTestShards,
  runCachedRunnerTests,
  runNodeTestFiles,
  runSafeBashShardedUnitTests
} from "../packages/safe-bash/scripts/run-sharded-unit-tests.mjs";

function createSafeBashFixture() {
  const volume = Volume.fromJSON({
    "/repo/package.json": JSON.stringify({ workspaces: ["packages/*"] }),
    "/repo/turbo.json": JSON.stringify({ tasks: { build: { dependsOn: ["^build"] } } }),
    "/repo/packages/safe-bash/package.json": JSON.stringify({
      name: "@poe-platform/safe-bash",
      version: "0.0.1"
    }),
    "/repo/packages/safe-bash/tsconfig.json": JSON.stringify({
      compilerOptions: { strict: true }
    }),
    "/repo/packages/safe-bash/src/index.ts": "export const ok = true;\n",
    "/repo/packages/safe-bash/src/a.test.ts": "import test from \"node:test\";\ntest(\"a\", () => {});\n",
    "/repo/packages/safe-bash/src/b.test.ts": "import test from \"node:test\";\ntest(\"b\", () => {});\n",
    "/repo/packages/safe-bash/src/c.test.ts": "import test from \"node:test\";\nprocess.chdir(\"/\");\n",
    "/repo/packages/safe-bash/scripts/first.test.mjs": "import test from \"node:test\";\ntest(\"r1\", () => {});\n",
    "/repo/packages/safe-bash/scripts/second.test.mjs": "import test from \"node:test\";\ntest(\"r2\", () => {});\n"
  });
  return createFsFromVolume(volume);
}

describe("package Node test CLI", () => {
  const root = "/repo/packages/safe-bash";

  it("runs every canonical file once without consulting the package cache", async () => {
    const fileSystem = createSafeBashFixture();
    fileSystem.writeFileSync(`${root}/package.json`, "cache inputs must not be read");
    const calls: string[][] = [];
    const files = ["src/b.test.ts", "src/a.test.ts", "src/c.test.ts"];
    expect(await runNodeTestFiles({ root, args: files, fileSystem, env: {},
      spawn: (_command: string, args: string[]) => { calls.push(args); return { status: 0 }; }
    })).toBe(0);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain("--experimental-test-isolation=none");
    expect(calls[1]).not.toContain("--experimental-test-isolation=none");
    expect(calls.flatMap(args => args.filter(arg => arg.endsWith(".test.ts")))).toEqual(files);
  });

  it.each([
    ["--test-name-pattern=real", "src/a.test.ts"],
    ["src/*.test.ts"],
    ["src/missing.test.ts"],
    ["/repo/packages/safe-bash/src/a.test.ts"],
    ["./src/a.test.ts"],
    ["src/../src/a.test.ts"],
    ["../../package.json"],
    ["src//a.test.ts"],
    ["src/a.test.ts", "src/a.test.ts"],
    ["src"],
    ["src/link.test.ts"]
  ])("preserves ordinary Node arguments %j", async (...args) => {
    const fileSystem = createSafeBashFixture();
    fileSystem.symlinkSync(`${root}/src/a.test.ts`, `${root}/src/link.test.ts`);
    const env = { PATH: "/usr/bin" };
    const calls: unknown[][] = [];
    expect(await runNodeTestFiles({ root, args, fileSystem, env,
      spawn: (...call: unknown[]) => { calls.push(call); return { status: 7 }; }
    })).toBe(7);
    expect(calls).toEqual([[process.execPath, ["--import", "tsx", "--test", "--test-concurrency=1", ...args], { cwd: root, stdio: "inherit", env }]]);
  });

  it.each([
    ["--test-concurrency=4", "src/*.test.ts"],
    ["--test-concurrency", "4", "src/*.test.ts"]
  ])("preserves explicit Node concurrency %j", async (...args) => {
    const calls: string[][] = [];
    expect(await runNodeTestFiles({ root, args, fileSystem: createSafeBashFixture(),
      spawn: (_command: string, childArgs: string[]) => { calls.push(childArgs); return { status: 0 }; }
    })).toBe(0);
    expect(calls).toEqual([["--import", "tsx", "--test", ...args]]);
  });

  it("rejects empty arguments before starting a child", async () => {
    let calls = 0;
    await expect(runNodeTestFiles({ root, args: [], fileSystem: createSafeBashFixture(),
      spawn: () => { calls++; return { status: 0 }; }
    })).rejects.toThrow("No test files supplied");
    expect(calls).toBe(0);
  });

  it("propagates ordinary Node spawn failures", async () => {
    const error = new Error("spawn failed");
    await expect(runNodeTestFiles({ root, args: ["--help"], fileSystem: createSafeBashFixture(),
      spawn: () => ({ error })
    })).rejects.toBe(error);
  });
});

describe("safe-bash sharded unit runner", () => {
  it.each([undefined, 1, 2])("bounds independent groups with concurrency %s", async concurrency => {
    const fileSystem = createSafeBashFixture();
    const started: string[] = [];
    const release: Array<() => void> = [];
    let active = 0, peak = 0;
    const result = runSafeBashShardedUnitTests({
      root: "/repo/packages/safe-bash", fileSystem, env: {}, cacheStore: null,
      files: ["src/a.test.ts", "src/b.test.ts", "src/c.test.ts"], sharedShardSize: 1,
      execution: concurrency === undefined ? undefined : { shardIndex: 0, shardCount: 1, concurrency },
      spawn: (_command: string, args: string[]) => {
        started.push(args.at(-1)!);
        peak = Math.max(peak, ++active);
        expect(args).toContain("--test-concurrency=1");
        return new Promise(resolve => release.push(() => { active--; resolve({ status: 0 }); }));
      }
    });
    expect(started).toEqual(["src/a.test.ts", "src/b.test.ts"].slice(0, concurrency ?? 2));
    for (let completed = 0; completed < 3; completed++) {
      release[completed]();
      await new Promise(resolve => setImmediate(resolve));
    }
    expect(await result).toBe(0);
    expect(started).toEqual(["src/a.test.ts", "src/b.test.ts", "src/c.test.ts"]);
    expect(peak).toBe(concurrency ?? 2);
  });

  it("waits for an active group and stops queued groups after a spawn error", async () => {
    const started: string[] = [];
    const error = new Error("spawn failed");
    let finish!: () => void;
    let settled = false;
    const running = runSafeBashShardedUnitTests({
      root: "/repo/packages/safe-bash", fileSystem: createSafeBashFixture(), env: {}, cacheStore: null,
      files: ["src/a.test.ts", "src/b.test.ts", "src/c.test.ts"], sharedShardSize: 1,
      spawn: (_command: string, args: string[]) => {
        started.push(args.at(-1)!);
        if (args.at(-1) === "src/a.test.ts") return Promise.reject(error);
        return new Promise(resolve => { finish = () => resolve({ status: 0 }); });
      }
    });
    const outcome = running.then(status => ({ status }), error => ({ error })).then(value => { settled = true; return value; });
    await new Promise(resolve => setImmediate(resolve));
    expect(settled).toBe(false);
    expect(started).toEqual(["src/a.test.ts", "src/b.test.ts"]);
    finish();
    expect(await outcome).toEqual({ error });
    expect(started).toEqual(["src/a.test.ts", "src/b.test.ts"]);
  });

  it.each(["tests/helpers.ts", "tests/fixtures/expected.json", "tests/integration/native.txt"])("reruns a cached test after %s changes", async input => {
    const fileSystem = createSafeBashFixture();
    const root = "/repo/packages/safe-bash";
    fileSystem.mkdirSync(`${root}/${input.slice(0, input.lastIndexOf("/"))}`, { recursive: true });
    fileSystem.writeFileSync(`${root}/${input}`, "first reference");
    let calls = 0;
    const run = () => runSafeBashShardedUnitTests({ root, fileSystem, env: {}, files: ["src/a.test.ts"],
      spawn: () => { calls++; return { status: 0 }; } });
    expect(await run()).toBe(0);
    expect(await run()).toBe(0);
    expect(calls).toBe(1);
    fileSystem.writeFileSync(`${root}/${input}`, "changed reference");
    expect(await run()).toBe(0);
    expect(calls).toBe(2);
  });

  it("keys isolated checks from published pins without reading dependency workspaces", () => {
    const fileSystem = createSafeBashFixture();
    const root = "/repo/packages/safe-bash";
    const manifest = {
      name: "@poe-platform/safe-bash", version: "1.0.0",
      devDependencies: { "safe-bash-contracts": "npm:@poe-platform/safe-bash-contracts@0.0.2" },
      poeCode: { integration: { privateWorkspaces: { "safe-bash-contracts": { version: "0.0.2" } } } }
    };
    fileSystem.writeFileSync(`${root}/package.json`, JSON.stringify(manifest));
    fileSystem.writeFileSync("/repo/package.json", JSON.stringify({ workspaces: ["packages/safe-bash"] }));
    fileSystem.writeFileSync("/repo/turbo.json", JSON.stringify({ tasks: { build: { dependsOn: [] } } }));
    fileSystem.mkdirSync("/repo/packages/safe-bash-contracts/src", { recursive: true });
    fileSystem.writeFileSync("/repo/packages/safe-bash-contracts/src/index.ts", "unpublished source");
    fileSystem.writeFileSync("/repo/package-lock.json", JSON.stringify({ integrity: "first" }));
    const shards = [{ index: 0, isolate: false, files: ["src/a.test.ts"] }];
    const before = computeSafeBashShardKeys(root, shards, { fileSystem, env: {} });
    fileSystem.writeFileSync("/repo/packages/safe-bash-contracts/src/index.ts", "changed unpublished source");
    expect(computeSafeBashShardKeys(root, shards, { fileSystem, env: {} })).toEqual(before);
    manifest.devDependencies["safe-bash-contracts"] = "npm:@poe-platform/safe-bash-contracts@0.0.3";
    fileSystem.writeFileSync(`${root}/package.json`, JSON.stringify(manifest));
    const repinned = computeSafeBashShardKeys(root, shards, { fileSystem, env: {} });
    expect(repinned[0].key).not.toBe(before[0].key);
    fileSystem.writeFileSync("/repo/package-lock.json", JSON.stringify({ integrity: "second" }));
    expect(computeSafeBashShardKeys(root, shards, { fileSystem, env: {} })[0].key).not.toBe(repinned[0].key);
  });

  it.each([
    ["command", "src/index.ts"],
    ["pdf-engine", "src/index.ts"],
    ["shared-storage", "src/index.ts"],
    ["shared-storage", "package.json"],
    ["pdf-engine", "tsconfig.json"],
    ["pdf-engine", "scripts/build.mjs"],
    ["shared-storage", "vendor/data.json"],
    ["shared-storage", "native/codec.c"],
    ["shared-storage", "tools/generate.mjs"],
    ["shared-storage", "Cargo.toml"]
  ])("invalidates shard and file keys for declared workspace input %s/%s", (directory, filename) => {
    const fileSystem = createSafeBashFixture();
    const root = "/repo/packages/safe-bash";
    fileSystem.writeFileSync(`${root}/package.json`, JSON.stringify({
      name: "@poe-platform/safe-bash", version: "0.0.1",
      devDependencies: { "safe-bash-command-widget": "*", "@poe-code/pdf-ast": "*" },
      poeCode: { integration: { privateWorkspaces: {
        "safe-bash-command-widget": { version: "0.0.1" },
        "@poe-code/pdf-ast": { version: "0.0.1" }
      } } }
    }));
    for (const [dir, name, dependencies] of [
      ["command", "safe-bash-command-widget", { "@poe-code/storage": "*" }],
      ["pdf-engine", "@poe-code/pdf-ast", { "@poe-code/storage": "*" }],
      ["shared-storage", "@poe-code/storage", {}]
    ] as const) {
      const workspace = `/repo/packages/${dir}`;
      fileSystem.mkdirSync(`${workspace}/src`, { recursive: true });
      for (const subdirectory of ["scripts", "native", "vendor", "tools"]) fileSystem.mkdirSync(`${workspace}/${subdirectory}`, { recursive: true });
      fileSystem.writeFileSync(`${workspace}/package.json`, JSON.stringify({ name, version: "0.0.1", dependencies }));
      fileSystem.writeFileSync(`${workspace}/src/index.ts`, "export const value = 1;\n");
      fileSystem.writeFileSync(`${workspace}/vendor/data.json`, "{}");
      fileSystem.writeFileSync(`${workspace}/native/codec.c`, "int value = 1;");
      fileSystem.writeFileSync(`${workspace}/tools/generate.mjs`, "export const value = 1;");
      fileSystem.writeFileSync(`${workspace}/Cargo.toml`, "[package]\nname = 'engine'");
      fileSystem.writeFileSync(`${workspace}/tsconfig.json`, JSON.stringify({ compilerOptions: { strict: true } }));
      fileSystem.writeFileSync(`${workspace}/scripts/build.mjs`, "export const target = 'es2022';\n");
    }
    const shards = partitionSafeBashTestShards(root, ["src/a.test.ts", "src/b.test.ts"], { fileSystem });
    const before = computeSafeBashShardKeys(root, shards, { fileSystem, env: {} });
    const target = `/repo/packages/${directory}/${filename}`;
    const text = fileSystem.readFileSync(target, "utf8") as string;
    fileSystem.writeFileSync(target, filename.endsWith(".json")
      ? JSON.stringify({ ...JSON.parse(text), changed: true }) : text + "export const changed = true;\n");
    const after = computeSafeBashShardKeys(root, shards, { fileSystem, env: {} });
    expect(after[0].key).not.toBe(before[0].key);
    for (const file of shards[0].files) expect(after[0].fileKeys[file]).not.toBe(before[0].fileKeys[file]);
  });

  it("hashes new source inputs without historical admission metadata", () => {
    const fileSystem = createSafeBashFixture();
    const root = "/repo/packages/safe-bash";
    const shards = [{ index: 0, isolate: false, files: ["src/a.test.ts"] }];
    const before = computeSafeBashShardKeys(root, shards, { fileSystem, env: {} });
    fileSystem.mkdirSync(`${root}/src/commands/new`, { recursive: true });
    fileSystem.writeFileSync(`${root}/src/commands/new/index.ts`, "export const value = 1;");
    const after = computeSafeBashShardKeys(root, shards, { fileSystem, env: {} });
    expect(after[0].key).not.toBe(before[0].key);
  });

  it.each([
    ["null", null, "Invalid private workspace declarations"],
    ["array", ["missing"], "Invalid private workspace declarations"],
    ["missing package", { missing: {} }, "Missing private workspace: missing"]
  ])("rejects incomplete cache inputs for %s", (_label, privateWorkspaces, message) => {
    const fileSystem = createSafeBashFixture();
    const root = "/repo/packages/safe-bash";
    fileSystem.writeFileSync(`${root}/package.json`, JSON.stringify({
      name: "@poe-platform/safe-bash", version: "0.0.1", poeCode: { integration: { privateWorkspaces } }
    }));
    expect(() => computeSafeBashShardKeys(root, [], { fileSystem, env: {} })).toThrow(message);
  });

  it.each(["/repo/package-lock.json", "/repo/packages/safe-bash/scripts/run-sharded-unit-tests.mjs"])("invalidates both cache levels when tooling input %s changes", input => {
    const fileSystem = createSafeBashFixture();
    const root = "/repo/packages/safe-bash";
    fileSystem.writeFileSync(input, "before");
    const shards = [{ index: 0, isolate: false, files: ["src/a.test.ts"] }];
    const before = computeSafeBashShardKeys(root, shards, { fileSystem, env: {} });
    fileSystem.writeFileSync(input, "after");
    const after = computeSafeBashShardKeys(root, shards, { fileSystem, env: {} });
    expect(after[0].key).not.toBe(before[0].key);
    expect(after[0].fileKeys["src/a.test.ts"]).not.toBe(before[0].fileKeys["src/a.test.ts"]);
  });

  it("runs uncached tests without inspecting cache-only workspace inputs", async () => {
    const fileSystem = createSafeBashFixture();
    const root = "/repo/packages/safe-bash";
    fileSystem.writeFileSync(`${root}/package.json`, "not valid JSON");
    const calls: string[][] = [];
    expect(await runSafeBashShardedUnitTests({ root, fileSystem, env: { POE_CHECK_CACHE: "0" }, files: ["src/a.test.ts"],
      spawn: (_command: string, args: string[]) => { calls.push(args); return { status: 0 }; }
    })).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toContain("--conditions=poe-code-source");
  });

  it("partitions shared and isolated test files into bounded serial shards", () => {
    const fileSystem = createSafeBashFixture();
    const shards = partitionSafeBashTestShards(
      "/repo/packages/safe-bash",
      ["src/a.test.ts", "src/b.test.ts", "src/c.test.ts"],
      { fileSystem, sharedShardSize: 1, isolatedShardSize: 2 }
    );
    expect(shards).toEqual([
      { index: 0, isolate: false, files: ["src/a.test.ts"] },
      { index: 1, isolate: false, files: ["src/b.test.ts"] },
      { index: 2, isolate: true, files: ["src/c.test.ts"] }
    ]);
  });

  it("isolates the imported offline guard before its first execution without isolating siblings", async () => {
    const fileSystem = createSafeBashFixture();
    const root = "/repo/packages/safe-bash";
    const holdout = "tests/commands/network-zero-caps-review/holdout.test.ts";
    const sibling = "tests/commands/network-zero-caps-review/sibling.test.ts";
    fileSystem.mkdirSync(`${root}/tests/commands/network-zero-caps-review`, { recursive: true });
    fileSystem.writeFileSync(`${root}/${holdout}`, 'import { assertOffline } from "./offline.mjs";\n');
    fileSystem.writeFileSync(`${root}/${sibling}`, 'import test from "node:test";\ntest("sibling", () => {});\n');
    expect(partitionSafeBashTestShards(root, [holdout, sibling], { fileSystem })).toEqual([
      { index: 0, isolate: false, files: [sibling] },
      { index: 1, isolate: true, files: [holdout] }
    ]);
    const calls: string[][] = [];
    const status = await runSafeBashShardedUnitTests({
      root,
      repoRoot: "/repo",
      fileSystem,
      env: { PATH: "/usr/bin", POE_CHECK_CACHE: "0" },
      files: [holdout],
      spawn: (_cmd: string, args: string[]) => {
        calls.push(args);
        return { status: 0 };
      }
    });
    expect(status).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain(holdout);
    expect(calls[0]).not.toContain("--experimental-test-isolation=none");
  });

  it.each([
    "tests/commands/regex-execution/cleanup-registration/controls.test.ts",
    "tests/commands/regex-execution/continuation/glob-transport.test.ts",
    "tests/commands/regex-execution/executor.test.ts",
    "tests/commands/regex-execution/followup/messageerror.test.ts",
    "tests/commands/expr/abort-reason-regression.test.ts",
    "tests/commands/expr/regex-lifecycle.test.ts"
  ])("isolates the Worker-patching harness %s on its first execution", async file => {
    const fileSystem = createSafeBashFixture();
    const root = "/repo/packages/safe-bash";
    const entry = file;
    fileSystem.mkdirSync(`${root}/${entry.slice(0, entry.lastIndexOf("/"))}`, { recursive: true });
    fileSystem.writeFileSync(`${root}/${entry}`, 'workersModule.Worker = ControlledWorker;\nsyncBuiltinESMExports();\n');
    expect(partitionSafeBashTestShards(root, [entry, "src/a.test.ts"], { fileSystem })).toEqual([
      { index: 0, isolate: false, files: ["src/a.test.ts"] },
      { index: 1, isolate: true, files: [entry] }
    ]);
    const calls: string[][] = [];
    expect(await runSafeBashShardedUnitTests({
      root,
      repoRoot: "/repo",
      fileSystem,
      env: { PATH: "/usr/bin", POE_CHECK_CACHE: "0" },
      files: [entry],
      spawn: (_cmd: string, args: string[]) => {
        calls.push(args);
        return { status: 0 };
      }
    })).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain(entry);
    expect(calls[0]).not.toContain("--experimental-test-isolation=none");
  });

  it("isolates process-wide promise counts without isolating sibling tests", async () => {
    const fileSystem = createSafeBashFixture();
    const root = "/repo/packages/safe-bash";
    const measured = "tests/shell/case-conversion-batching.test.ts";
    const sibling = "src/a.test.ts";
    fileSystem.mkdirSync(`${root}/tests/shell`, { recursive: true });
    fileSystem.writeFileSync(`${root}/${measured}`, 'import { createHook } from "node:async_hooks";\n');
    expect(partitionSafeBashTestShards(root, [measured, sibling], { fileSystem })).toEqual([
      { index: 0, isolate: false, files: [sibling] },
      { index: 1, isolate: true, files: [measured] }
    ]);
    const calls: string[][] = [];
    expect(await runSafeBashShardedUnitTests({
      root, repoRoot: "/repo", fileSystem,
      env: { PATH: "/usr/bin", POE_CHECK_CACHE: "0" },
      files: [measured, sibling],
      spawn: (_cmd: string, args: string[]) => { calls.push(args); return { status: 0 }; }
    })).toBe(0);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain(sibling);
    expect(calls[0]).toContain("--experimental-test-isolation=none");
    expect(calls[1]).toContain(measured);
    expect(calls[1]).not.toContain("--experimental-test-isolation=none");
  });

  it("isolates tests that replace Node builtin exports", () => {
    const fileSystem = createSafeBashFixture();
    fileSystem.writeFileSync("/repo/packages/safe-bash/src/a.test.ts",
      'import { syncBuiltinESMExports } from "node:module";\nsyncBuiltinESMExports();\n');
    const shards = partitionSafeBashTestShards("/repo/packages/safe-bash",
      ["src/a.test.ts", "src/b.test.ts"], { fileSystem });
    expect(shards).toEqual([
      { index: 0, isolate: false, files: ["src/b.test.ts"] },
      { index: 1, isolate: true, files: ["src/a.test.ts"] }
    ]);
  });

  it("computes per-shard and per-file keys and invalidates only modified test files", () => {
    const fileSystem = createSafeBashFixture();
    const raw = partitionSafeBashTestShards(
      "/repo/packages/safe-bash",
      ["src/a.test.ts", "src/b.test.ts"],
      { fileSystem, sharedShardSize: 2 }
    );
    const first = computeSafeBashShardKeys("/repo/packages/safe-bash", raw, { fileSystem });
    fileSystem.writeFileSync(
      "/repo/packages/safe-bash/src/b.test.ts",
      "import test from \"node:test\";\ntest(\"b changed\", () => {});\n"
    );
    const second = computeSafeBashShardKeys("/repo/packages/safe-bash", raw, { fileSystem });
    expect(second[0].key).not.toBe(first[0].key);
    expect(second[0].fileKeys["src/a.test.ts"]).toBe(first[0].fileKeys["src/a.test.ts"]);
    expect(second[0].fileKeys["src/b.test.ts"]).not.toBe(first[0].fileKeys["src/b.test.ts"]);
  });

  it("runs uncached files in single-process serial mode and only re-runs changed files on partial cache hit", async () => {
    const fileSystem = createSafeBashFixture();
    const calls: string[][] = [];
    const status1 = await runSafeBashShardedUnitTests({
      root: "/repo/packages/safe-bash",
      repoRoot: "/repo",
      fileSystem,
      env: { PATH: "/usr/bin" },
      files: ["src/a.test.ts", "src/b.test.ts"],
      sharedShardSize: 2,
      spawn: (_cmd: string, args: string[]) => {
        calls.push(args);
        return { status: 0 };
      }
    });
    expect(status1).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("--test-concurrency=1");
    expect(calls[0]).toContain("--experimental-test-isolation=none");
    expect(calls[0].filter(a => a.endsWith(".test.ts"))).toEqual(["src/a.test.ts", "src/b.test.ts"]);

    // Second run with no changes hits cache completely
    const status2 = await runSafeBashShardedUnitTests({
      root: "/repo/packages/safe-bash",
      repoRoot: "/repo",
      fileSystem,
      env: { PATH: "/usr/bin" },
      files: ["src/a.test.ts", "src/b.test.ts"],
      sharedShardSize: 2,
      spawn: (_cmd: string, args: string[]) => {
        calls.push(args);
        return { status: 0 };
      }
    });
    expect(status2).toBe(0);
    expect(calls).toHaveLength(1);

    // Modify only src/b.test.ts -> only src/b.test.ts runs
    fileSystem.writeFileSync(
      "/repo/packages/safe-bash/src/b.test.ts",
      "import test from \"node:test\";\ntest(\"b2\", () => {});\n"
    );
    const status3 = await runSafeBashShardedUnitTests({
      root: "/repo/packages/safe-bash",
      repoRoot: "/repo",
      fileSystem,
      env: { PATH: "/usr/bin" },
      files: ["src/a.test.ts", "src/b.test.ts"],
      sharedShardSize: 2,
      spawn: (_cmd: string, args: string[]) => {
        calls.push(args);
        return { status: 0 };
      }
    });
    expect(status3).toBe(0);
    expect(calls).toHaveLength(2);
    expect(calls[1].filter(a => a.endsWith(".test.ts"))).toEqual(["src/b.test.ts"]);
  });

  it("preserves a shared failure without retrying or caching success", async () => {
    const fileSystem = createSafeBashFixture();
    const calls: string[][] = [];
    const writes: unknown[] = [];
    const status = await runSafeBashShardedUnitTests({
      root: "/repo/packages/safe-bash",
      repoRoot: "/repo",
      fileSystem,
      env: { PATH: "/usr/bin" },
      files: ["src/a.test.ts", "src/b.test.ts"],
      sharedShardSize: 2,
      cacheStore: { read() {}, write(...entry: unknown[]) { writes.push(entry); } },
      spawn: (_cmd: string, args: string[]) => {
        calls.push(args);
        return { status: args.includes("--experimental-test-isolation=none") ? 7 : 0 };
      }
    });
    expect(status).toBe(7);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("--experimental-test-isolation=none");
    expect(writes).toEqual([]);
  });

  it.each([1, 2])("runs queued groups after failures with concurrency %s and caches only successes", async concurrency => {
    const fileSystem = createSafeBashFixture();
    const root = "/repo/packages/safe-bash";
    fileSystem.writeFileSync(`${root}/src/d.test.ts`, 'import test from "node:test";\ntest("d", () => {});\n');
    const files = ["src/a.test.ts", "src/b.test.ts", "src/d.test.ts", "src/c.test.ts"];
    const calls: string[] = [];
    let fail = true;
    const run = () => runSafeBashShardedUnitTests({
      root, fileSystem, env: {}, files, sharedShardSize: 1,
      execution: { shardIndex: 0, shardCount: 1, concurrency },
      spawn: (_command: string, args: string[]) => {
        const file = args.at(-1)!;
        calls.push(file);
        return { status: fail && file === "src/a.test.ts" ? 7 : fail && file === "src/c.test.ts" ? 9 : 0 };
      }
    });
    expect(await run()).toBe(7);
    expect(calls).toEqual(files);
    calls.length = 0;
    fail = false;
    expect(await run()).toBe(0);
    expect(calls).toEqual(["src/a.test.ts", "src/c.test.ts"]);
    calls.length = 0;
    expect(await run()).toBe(0);
    expect(calls).toEqual([]);
  });

  it("waits for the active group after queued groups finish with failures", async () => {
    const calls: string[] = [];
    let finish!: () => void;
    let settled = false;
    const running = runSafeBashShardedUnitTests({
      root: "/repo/packages/safe-bash", fileSystem: createSafeBashFixture(), env: {}, cacheStore: null,
      files: ["src/a.test.ts", "src/b.test.ts", "src/c.test.ts"], sharedShardSize: 1,
      spawn: (_command: string, args: string[]) => {
        const file = args.at(-1)!;
        calls.push(file);
        return file === "src/b.test.ts" ? new Promise(resolve => { finish = () => resolve({ status: 0 }); })
          : { status: file === "src/a.test.ts" ? 7 : 9 };
      }
    }).then(status => { settled = true; return status; });
    await new Promise(resolve => setImmediate(resolve));
    expect(settled).toBe(false);
    expect(calls).toEqual(["src/a.test.ts", "src/b.test.ts", "src/c.test.ts"]);
    finish();
    expect(await running).toBe(7);
  });

  it.each(["src/cooperation.test.ts", "src/ods-conversion.test.ts"])("isolates Soffice global mutations in %s", file => {
    const fileSystem = createSafeBashFixture();
    const root = "/repo/packages/safe-bash";
    fileSystem.writeFileSync(`${root}/${file}`, 'Date.now = () => 0;\n');
    expect(partitionSafeBashTestShards(root, [file, "src/a.test.ts"], { fileSystem })).toEqual([
      { index: 0, isolate: false, files: ["src/a.test.ts"] },
      { index: 1, isolate: true, files: [file] }
    ]);
  });

  it("runs runner .test.mjs files serially with --test-concurrency=1 and caches each passing file", () => {
    const fileSystem = createSafeBashFixture();
    const calls: string[][] = [];
    const status1 = runCachedRunnerTests({
      root: "/repo/packages/safe-bash",
      repoRoot: "/repo",
      args: ["scripts/first.test.mjs", "scripts/second.test.mjs"],
      fileSystem,
      env: { PATH: "/usr/bin" },
      spawn: (_cmd: string, args: string[]) => {
        calls.push(args);
        return { status: 0 };
      }
    });
    expect(status1).toBe(0);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain("--test-concurrency=1");
    expect(calls[0].at(-1)).toBe("scripts/first.test.mjs");
    expect(calls[1].at(-1)).toBe("scripts/second.test.mjs");

    // Modify only second.test.mjs -> only second.test.mjs re-runs
    fileSystem.writeFileSync(
      "/repo/packages/safe-bash/scripts/second.test.mjs",
      "import test from \"node:test\";\ntest(\"r2 updated\", () => {});\n"
    );
    const status2 = runCachedRunnerTests({
      root: "/repo/packages/safe-bash",
      repoRoot: "/repo",
      args: ["scripts/first.test.mjs", "scripts/second.test.mjs"],
      fileSystem,
      env: { PATH: "/usr/bin" },
      spawn: (_cmd: string, args: string[]) => {
        calls.push(args);
        return { status: 0 };
      }
    });
    expect(status2).toBe(0);
    expect(calls).toHaveLength(3);
    expect(calls[2].at(-1)).toBe("scripts/second.test.mjs");
  });
});
