import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createFsFromVolume, Volume } from "memfs";
import { discoverTests, integrationExclusions, loadBoundaries } from "./integration-inputs.mjs";
import { parseTestExecution, runTests } from "./test.mjs";
import { planTestPhases, planTestShards, validateShardArguments } from "./test-shards.mjs";
import { verifyTypecheckInputs } from "./typecheck-inputs.mjs";
import { currentConsumerPaths, currentSourceConsumerGroups } from "../tests/plugins/qualified-current-release/consumers.mjs";

const owner = "fixture producer";

test("type inputs require current consumers without historical inventories", () => {
  const current = [...new Set([...currentConsumerPaths(), ...currentSourceConsumerGroups.flatMap(group => group.files)])];
  const fileSystem = createFsFromVolume(Volume.fromJSON(Object.fromEntries([
    ["/package/integration-boundaries.json", JSON.stringify({ version: 1, heldSourceFiles: [], heldEvidenceDirectories: [], fixtureDirectories: [] })],
    ["/package/tsconfig.json", JSON.stringify({ include: ["src/**/*.ts", "tests/**/*.test.ts"], exclude: [] })],
    ...current.map(path => ["/package/" + path, "export {};"]),
  ])));
  assert.equal(verifyTypecheckInputs("/package", fileSystem).currentConsumers, currentConsumerPaths().length);
  fileSystem.unlinkSync("/package/" + current[0]);
  assert.throws(() => verifyTypecheckInputs("/package", fileSystem));
});

function shardFixture() {
  const selected = ["tests/safe-a.test.ts", "tests/safe-b.test.ts", "tests/native.test.ts"];
  const contents = new Map([
    ["/package/integration-boundaries.json", Buffer.from(JSON.stringify(boundary))],
    ["/package/" + fixture.owner, Buffer.from(owner)],
    ["/package/tests/safe-a.test.ts", Buffer.from("pure-a")],
    ["/package/tests/safe-b.test.ts", Buffer.from("pure-b")],
    ["/package/tests/helper.ts", Buffer.from("pure-helper")],
    ["/package/tests/native.test.ts", Buffer.from("native")],
  ]);
  const digest = path => createHash("sha256").update(contents.get("/package/" + path)).digest("hex");
  const profile = { version: 1, unknownWeightMs: 5000, weights: { "tests/safe-a.test.ts": 10, "tests/safe-b.test.ts": 10, "tests/native.test.ts": 20 } };
  const review = { version: 1, files: {
    "tests/safe-a.test.ts": { "tests/safe-a.test.ts": digest("tests/safe-a.test.ts"), "tests/helper.ts": digest("tests/helper.ts") },
    "tests/safe-b.test.ts": { "tests/safe-b.test.ts": digest("tests/safe-b.test.ts") },
  } };
  contents.set("/package/scripts/test-duration-weights.json", Buffer.from(JSON.stringify(profile)));
  contents.set("/package/scripts/test-parallel-review.json", Buffer.from(JSON.stringify(review)));
  const fileSystem = { ...fileSystemFor(contents), globSync(ignoredPattern, options) { return selected.filter(path => !options.exclude(path)); } };
  return { selected, contents, profile, review, fileSystem };
}

test("Bash shards: env parsing is opt-in and strictly bounded", () => {
  assert.equal(parseTestExecution({}), undefined);
  assert.deepEqual(parseTestExecution({ SAFE_BASH_TEST_SHARD: "1/4" }), { shardIndex: 0, shardCount: 4, concurrency: 1 });
  assert.deepEqual(parseTestExecution({ SAFE_BASH_TEST_SHARD: "4/4", SAFE_BASH_TEST_CONCURRENCY: "2" }), { shardIndex: 3, shardCount: 4, concurrency: 2 });
  assert.deepEqual(parseTestExecution({ SAFE_BASH_TEST_CONCURRENCY: "2" }), { shardIndex: 0, shardCount: 1, concurrency: 2 });
  for (const value of ["", "0/4", "5/4", "1/3", "1/04", "01/4", " 1/4", "1/4 ", "1", undefined]) {
    assert.throws(() => parseTestExecution({ SAFE_BASH_TEST_SHARD: value }), /SAFE_BASH_TEST_SHARD/);
  }
  for (const value of ["", "0", "3", "02", "-1", "1.5", " 2", undefined]) {
    assert.throws(() => parseTestExecution({ SAFE_BASH_TEST_CONCURRENCY: value }), /SAFE_BASH_TEST_CONCURRENCY/);
  }
  for (const flag of ["--test-concurrency=8", "--test-shard=1/2", "--experimental-test-isolation=none", "--test-force-exit"]) {
    assert.throws(() => parseTestExecution({ SAFE_BASH_TEST_CONCURRENCY: "2", NODE_OPTIONS: flag }), /Conflicting NODE_OPTIONS/);
    assert.equal(parseTestExecution({ NODE_OPTIONS: flag }), undefined);
  }
});

test("Bash shards: longest-first balancing is deterministic with stable ties", () => {
  const files = ["d", "b", "a", "c", "e", "f", "g", "h"];
  const weights = { a: 8, b: 7, c: 6, d: 5, e: 4, f: 3, g: 2, h: 1 };
  const plan = planTestShards(files, weights, 4, 5000);
  assert.deepEqual(plan.map(shard => shard.estimatedMs), [9, 9, 9, 9]);
  assert.deepEqual(plan.map(shard => shard.files), [["a", "h"], ["b", "g"], ["c", "f"], ["d", "e"]]);
  assert.deepEqual(planTestShards([...files].reverse(), weights, 4, 5000), plan);
  assert.deepEqual(files, ["d", "b", "a", "c", "e", "f", "g", "h"]);
});

test("Bash shards: discovery is membership; missing weights and new files cannot disappear", () => {
  const files = ["known", "new", "other"];
  const plan = planTestShards(files, { known: 100, obsolete: 100000 }, 4, 5000);
  assert.deepEqual(plan.flatMap(shard => shard.files).sort(), [...files].sort());
  assert.equal(new Set(plan.flatMap(shard => shard.files)).size, files.length);
  assert.equal(plan.reduce((sum, shard) => sum + shard.estimatedMs, 0), 10100);
  assert.equal(plan.some(shard => shard.files.includes("obsolete")), false);
  assert.throws(() => planTestShards(["same", "same"], {}, 4, 5000), /duplicate/i);
  for (const weight of [0, -1, NaN, Infinity, "2"]) assert.throws(() => planTestShards(["known"], { known: weight }, 4, 5000));
  assert.throws(() => planTestShards(files, {}, 3, 5000));
  assert.throws(() => planTestShards(files, {}, 4, 0));
});

test("Bash shards: only reviewed unchanged pure files enter the parallel phase", () => {
  const specimen = shardFixture();
  assert.deepEqual(planTestPhases("/package", specimen.selected, 2, specimen.review, specimen.fileSystem), [
    { concurrency: 2, files: ["tests/safe-a.test.ts", "tests/safe-b.test.ts"] },
    { concurrency: 1, files: ["tests/native.test.ts"] },
  ]);
  specimen.contents.set("/package/tests/helper.ts", Buffer.from("changed helper"));
  assert.deepEqual(planTestPhases("/package", specimen.selected, 2, specimen.review, specimen.fileSystem), [{ concurrency: 1, files: specimen.selected }]);
  specimen.contents.delete("/package/tests/safe-b.test.ts");
  assert.deepEqual(planTestPhases("/package", specimen.selected, 2, specimen.review, specimen.fileSystem), [{ concurrency: 1, files: specimen.selected }]);
});

test("Bash shards: new and symlinked files stay serial without reading link targets", () => {
  const specimen = shardFixture();
  const fileSystem = { ...specimen.fileSystem, lstatSync(path) {
    if (path === "/package/tests/safe-a.test.ts") return { isFile: () => false, isSymbolicLink: () => true };
    return specimen.fileSystem.lstatSync(path);
  }, readFileSync(path) {
    assert.notEqual(path, "/package/tests/safe-a.test.ts");
    return specimen.fileSystem.readFileSync(path);
  } };
  const phases = planTestPhases("/package", [...specimen.selected, "tests/new.test.ts"], 2, specimen.review, fileSystem);
  assert.deepEqual(phases, [{ concurrency: 1, files: [...specimen.selected, "tests/new.test.ts"] }]);
  assert.deepEqual(planTestPhases("/package", specimen.selected, 1, specimen.review, fileSystem), [{ concurrency: 1, files: specimen.selected }]);
});

test("Bash shards: a singleton reviewed group needs no extra runner process", () => {
  const specimen = shardFixture();
  specimen.selected.splice(1, 1);
  const calls = [];
  assert.equal(runTests("/package", [], (ignoredExecutable, args) => { calls.push(args); return { status: 0 }; }, specimen.fileSystem, { shardIndex: 0, shardCount: 1, concurrency: 2 }), 0);
  assert.deepEqual(calls, [["--import", "tsx", "--test", "--test-concurrency=1", ...[...specimen.selected].sort()]]);
});

test("Bash shards: the executable rejects invalid opt-ins before discovery or test execution", () => {
  for (const [key, value] of [["SAFE_BASH_TEST_SHARD", "0/4"], ["SAFE_BASH_TEST_CONCURRENCY", "3"]]) {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    delete env.SAFE_BASH_TEST_SHARD;
    delete env.SAFE_BASH_TEST_CONCURRENCY;
    env[key] = value;
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("./test.mjs", import.meta.url))], { env, encoding: "utf8", timeout: 5000 });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(key), result.stderr);
  }
});

test("Bash shards: controlled arguments preserve selectors and reject scheduler bypasses", () => {
  for (const args of [[], ["--test-name-pattern", "some case"], ["--test-skip-pattern=skip", "--test-reporter=tap"], ["--test-reporter", "spec"]]) assert.doesNotThrow(() => validateShardArguments(args));
  for (const args of [["--test-concurrency=4"], ["--test-concurrency", "1"], ["--test-shard=1/2"], ["--experimental-test-isolation=none"], ["--test-force-exit"], ["--test-reporter-destination=result.tap"], ["tests/extra.test.ts"], ["--"], ["--test-name-pattern"]]) assert.throws(() => validateShardArguments(args));
});

test("Bash shards: phases are sequential, bounded, and strip scheduling env from children", () => {
  const specimen = shardFixture();
  const calls = [];
  assert.equal(runTests("/package", ["--test-name-pattern", "a case", "--test-reporter=tap"], (executable, args, options) => {
    assert.equal(executable, process.execPath);
    assert.equal(options.cwd, "/package"); assert.equal(options.stdio, "inherit");
    assert.equal(Object.hasOwn(options.env, "SAFE_BASH_TEST_SHARD"), false);
    assert.equal(Object.hasOwn(options.env, "SAFE_BASH_TEST_CONCURRENCY"), false);
    assert.equal(options.env.PATH, process.env.PATH);
    calls.push(args);
    return { status: 0 };
  }, specimen.fileSystem, { shardIndex: 0, shardCount: 1, concurrency: 2 }), 0);
  assert.deepEqual(calls, [
    ["--import", "tsx", "--test", "--test-concurrency=2", "--test-name-pattern", "a case", "--test-reporter=tap", "tests/safe-a.test.ts", "tests/safe-b.test.ts"],
    ["--import", "tsx", "--test", "--test-concurrency=1", "--test-name-pattern", "a case", "--test-reporter=tap", "tests/native.test.ts"],
  ]);
});

test("Bash shards: failure or termination prevents later phases without retries", () => {
  const specimen = shardFixture();
  for (const result of [{ status: 17 }, { status: null, signal: "SIGTERM" }]) {
    let calls = 0;
    assert.equal(runTests("/package", [], () => { calls++; return result; }, specimen.fileSystem, { shardIndex: 0, shardCount: 1, concurrency: 2 }), result.status ?? 1);
    assert.equal(calls, 1);
  }
  const failure = new Error("spawn failed");
  let calls = 0;
  assert.throws(() => runTests("/package", [], () => { calls++; return { error: failure }; }, specimen.fileSystem, { shardIndex: 0, shardCount: 1, concurrency: 2 }), error => error === failure);
  assert.equal(calls, 1);
});

test("Bash shards: all four runner selections cover discovery exactly once including new files", () => {
  const specimen = shardFixture();
  specimen.selected.push("tests/new.test.ts", "tests/review/run/source/frozen.test.ts", "tests/commands/xan-author-20260828/held.test.ts");
  const executed = [];
  for (let shardIndex = 0; shardIndex < 4; shardIndex++) {
    assert.equal(runTests("/package", [], (ignoredExecutable, args) => { executed.push(...args.filter(value => value.endsWith(".test.ts"))); return { status: 0 }; }, specimen.fileSystem, { shardIndex, shardCount: 4, concurrency: 2 }), 0);
  }
  assert.deepEqual(executed.sort(), ["tests/safe-a.test.ts", "tests/safe-b.test.ts", "tests/native.test.ts", "tests/new.test.ts"].sort());
});

test("Bash shards: empty shards do not accidentally invoke Node discovery", () => {
  const specimen = shardFixture();
  specimen.selected.splice(1);
  assert.equal(runTests("/package", [], () => { throw new Error("must not launch an empty shard"); }, specimen.fileSystem, { shardIndex: 3, shardCount: 4, concurrency: 2 }), 0);
});

test("Bash shards: maintained discovery union is dynamic, without profile-only members", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const files = discoverTests(root, loadBoundaries(root));
  const profile = JSON.parse(readFileSync(new URL("./test-duration-weights.json", import.meta.url)));
  const shards = planTestShards(files, profile.weights, 4, profile.unknownWeightMs);
  assert.deepEqual(shards.flatMap(shard => shard.files).sort(), files);
  assert.equal(new Set(shards.flatMap(shard => shard.files)).size, files.length);
  const expanded = planTestShards([...files, "tests/new-unweighted-shard-control.test.ts"], profile.weights, 4, profile.unknownWeightMs);
  assert.deepEqual(expanded.flatMap(shard => shard.files).sort(), [...files, "tests/new-unweighted-shard-control.test.ts"].sort());
});


const fixture = {
  path: "tests/review/run/source",
  owner: "tests/review/produce.mjs",
  sha256: createHash("sha256").update(owner).digest("hex"),
};
const boundary = {
  version: 1,
  heldSourceFiles: ["src/commands/xan/argv.ts"],
  heldEvidenceDirectories: ["tests/commands/xan-author-20260828"],
  fixtureDirectories: [fixture],
};


function fileSystemFor(files) {
  return {
    readdirSync(path) { return [...new Set([...files.keys()].filter(file => file.startsWith(path + "/")).map(file => file.slice(path.length + 1).split("/")[0]))]; },
    lstatSync(path) {
      assert.ok(files.has(path) || [...files.keys()].some(file => file.startsWith(path + "/")), `unexpected admission: ${path}`);
      return { isFile: () => files.has(path), isDirectory: () => !files.has(path), isSymbolicLink: () => false, size: files.get(path)?.length ?? 0 };
    },
    readFileSync(path) { assert.ok(files.has(path), `unexpected content read: ${path}`); return files.get(path); },
  };
}


test("discovery preserves YQ and neighboring failures while pruning explicit data roots", () => {
  const native = "tests/commands/regex-execution/continuation/artifacts/native";
  const candidates = [
    "tests/commands/yq-author-20260828/yq.test.ts",
    "tests/commands/yq-author-20260828/repair-allocation-v1/repair.test.ts",
    "tests/canonical/failing.test.ts",
    "tests/review/run/source-neighbor/failing.test.ts",
    `${native}-neighbor/failing.test.ts`,
    "tests/other/artifacts/native/failing.test.ts",
    "tests/review/run/source/tests/copied.test.ts",
    "tests/commands/xan-author-20260828/held.test.ts",
    `${native}/payload.test.ts`,
  ];
  const fileSystem = {
    globSync(pattern, options) {
      assert.deepEqual(pattern, ["tests/**/*.test.ts", "src/commands/op/op.test.ts"]);
      assert.equal(options.cwd, "/package");
      return candidates.filter(path => !options.exclude(path));
    },
  };
  assert.deepEqual(discoverTests("/package", boundary, fileSystem), candidates.slice(0, 6).sort());
});

test("maintained discovery includes both exact op adapter suites", () => {
  const names = ["src/commands/op/op.test.ts", "tests/commands/op-independent.test.ts"];
  const files = discoverTests("/package", boundary, {
    globSync(patterns, options) {
      assert.deepEqual(patterns, ["tests/**/*.test.ts", names[0]]);
      return names.filter(path => !options.exclude(path));
    }
  });
  for (const name of names) {
    assert.equal(files.filter(path => path === name).length, 1, name);
  }
});

test("empty discovery fails rather than reporting a green suite", () => {
  assert.throws(() => discoverTests("/package", boundary, { globSync: () => [] }), /No test files/);
});

test("integration exclusions retain exact files and directory boundaries", () => {
  assert.deepEqual(integrationExclusions(boundary), [
    "src/commands/xan/argv.ts",
    "tests/commands/xan-author-20260828",
    "tests/review/run/source",
  ]);
});


test("aggregate runner keeps shell composition and leaves command and stress suites opt-in", () => {
  const owned = ["tests/contracts/command.test.ts", "tests/docx/tests/public-shell.test.ts", "tests/plugins/registry.test.ts", "tests/shell/parser.test.ts", "tests/worker/filesystem.test.ts"];
  const extended = ["tests/commands/python/default-runtime.test.ts", "tests/shell-stress/large.test.ts", "tests/stress/performance.test.ts"];
  const files = [...owned, ...extended].sort();
  const fileSystem = {
    ...fileSystemFor(new Map([["/package/integration-boundaries.json", Buffer.from(JSON.stringify(boundary))], ["/package/" + fixture.owner, Buffer.from(owner)]])),
    globSync() { return [...files]; },
  };
  for (const [options, expected] of [[["--aggregate"], owned], [[], files]]) {
    assert.equal(runTests("/package", options, (executable, args) => {
      assert.ok(!args.includes("--aggregate"));
      assert.deepEqual(args.filter(arg => arg.endsWith(".test.ts")), expected);
      return { status: 17 };
    }, fileSystem), 17);
  }
});

test("runner forwards serial options and preserves real failure status", () => {
  const metadata = Buffer.from(JSON.stringify(boundary));
  const fileSystem = {
    ...fileSystemFor(new Map([["/package/integration-boundaries.json", metadata], ["/package/" + fixture.owner, Buffer.from(owner)]])),
    globSync() { return ["tests/commands/yq-author-20260828/yq.test.ts"]; },
  };
  const spawn = (executable, args, options) => {
    assert.equal(executable, process.execPath);
    assert.deepEqual(args, ["--import", "tsx", "--test", "--test-concurrency=1", "--test-reporter=tap", "tests/commands/yq-author-20260828/yq.test.ts"]);
    assert.deepEqual(options, { cwd: "/package", stdio: "inherit" });
    return { status: 17 };
  };
  assert.equal(runTests("/package", ["--test-concurrency=1", "--test-reporter=tap"], spawn, fileSystem), 17);
  assert.equal(runTests("/package", [], () => ({ status: null, signal: "SIGTERM" }), fileSystem), 1);
  const failure = new Error("spawn unavailable");
  assert.throws(() => runTests("/package", [], () => ({ error: failure }), fileSystem), error => error === failure);
});

test("runner defaults to serial execution and preserves explicit concurrency overrides verbatim", () => {
  const files = ["tests/commands/yq-author-20260828/yq.test.ts", "tests/current/failing.test.ts"];
  const fileSystem = {
    ...fileSystemFor(new Map([["/package/integration-boundaries.json", Buffer.from(JSON.stringify(boundary))], ["/package/" + fixture.owner, Buffer.from(owner)]])),
    globSync() { return [...files]; },
  };
  for (const [options, expected] of [
    [[], ["--test-concurrency=1"]],
    [["--test-reporter=tap"], ["--test-concurrency=1", "--test-reporter=tap"]],
    [["--test-concurrency=4", "--test-reporter=tap"], ["--test-concurrency=4", "--test-reporter=tap"]],
    [["--test-reporter=tap", "--test-concurrency", "2"], ["--test-reporter=tap", "--test-concurrency", "2"]],
    [["--test-concurrency=invalid"], ["--test-concurrency=invalid"]],
    [["--test-concurrency"], ["--test-concurrency"]],
    [["--test-concurrency-extra=4"], ["--test-concurrency=1", "--test-concurrency-extra=4"]],
  ]) {
    const forwarded = Object.freeze([...options]);
    assert.equal(runTests("/package", forwarded, (executable, args, spawnOptions) => {
      assert.equal(executable, process.execPath);
      assert.deepEqual(args, ["--import", "tsx", "--test", ...expected, ...files]);
      assert.deepEqual(spawnOptions, { cwd: "/package", stdio: "inherit" });
      return { status: 19 };
    }, fileSystem), 19);
    assert.deepEqual(forwarded, options);
  }
});


test("built package prerequisites include nested platform conditions and preserve denials", async () => {
  const { requireBuiltPackage } = await import("./typecheck-inputs.mjs");
  const memory = createFsFromVolume(Volume.fromJSON({
    "/package/package.json": JSON.stringify({ exports: {
      ".": { types: { browser: "./dist/core.d.ts", default: "./dist/index.d.ts" }, browser: "./dist/core.browser.js", import: "./dist/index.js" },
      "./node": { types: "./dist/node.d.ts", browser: null, import: "./dist/node.js" },
      "./contracts/*": { types: "./dist/contracts/*.d.ts", import: "./dist/contracts/*.js" },
    } }),
    "/package/dist/core.d.ts": "",
    "/package/dist/index.d.ts": "",
    "/package/dist/core.browser.js": "",
    "/package/dist/index.js": "",
    "/package/dist/node.d.ts": "",
    "/package/dist/node.js": "",
  }));
  assert.doesNotThrow(() => requireBuiltPackage("/package", memory));
  for (const path of ["core.d.ts", "index.d.ts", "core.browser.js", "index.js", "node.d.ts", "node.js"]) {
    memory.unlinkSync(`/package/dist/${path}`);
    assert.throws(() => requireBuiltPackage("/package", memory), { code: "TYPECHECK_BUILD_REQUIRED" });
    memory.writeFileSync(`/package/dist/${path}`, "");
  }
});

test("alternate typecheck emission guards output before compilation and preserves failures", async () => {
  const { buildForTypecheck } = await import("./typecheck-inputs.mjs");
  const directories = [];
  const fileSystem = {
    async realpath(path) { directories.push(path); return path === "/package/dist" ? "/outside" : path; },
    async lstat() { throw new Error("unexpected lstat"); },
  };
  let compilations = 0;
  await assert.rejects(() => buildForTypecheck("/package", () => { compilations++; }, fileSystem), /inside the package/);
  assert.equal(compilations, 0);
  assert.deepEqual(directories, ["/package/dist", "/package"]);
  fileSystem.realpath = async path => path;
  await buildForTypecheck("/package", (label, args) => {
    compilations++;
    assert.equal(label, "build");
    assert.deepEqual(args, ["/package/scripts/build.mjs"]);
    return { status: 0 };
  }, fileSystem);
  assert.equal(compilations, 1);
  await assert.rejects(() => buildForTypecheck("/package", () => ({ status: 2 }), fileSystem), /Production build failed/);
});


test("runner exact file selection uses authenticated discovery and retains serial execution", () => {
  const files = ["tests/commands/yq-author-20260828/yq.test.ts", "tests/current/other.test.ts"];
  const fileSystem = {
    ...fileSystemFor(new Map([["/package/integration-boundaries.json", Buffer.from(JSON.stringify(boundary))], ["/package/" + fixture.owner, Buffer.from(owner)]])),
    globSync() { return [...files]; },
  };
  assert.equal(runTests("/package", ["--test-file=" + files[0], "--test-reporter=tap"], (executable, args) => {
    assert.equal(executable, process.execPath);
    assert.deepEqual(args, ["--import", "tsx", "--test", "--test-concurrency=1", "--test-reporter=tap", files[0]]);
    return { status: 0, signal: null };
  }, fileSystem), 0);
  for (const selection of [[""], ["../outside.test.ts"], ["tests/missing.test.ts"], [files[0], files[0]]]) {
    assert.throws(() => runTests("/package", selection.map(file => "--test-file=" + file), () => { assert.fail("invalid selection must not spawn"); }, fileSystem), /selection/);
  }
  assert.throws(() => runTests("/package", ["--test-file=" + files[0]], () => { assert.fail("selection must not alter shards"); }, fileSystem, { shardIndex: 0, shardCount: 4, concurrency: 1 }), /selection/);
});


test("current discovery reads exclusion metadata without historical fixture owners", () => {
  const boundaries = {
    version: 1,
    heldSourceFiles: [],
    heldEvidenceDirectories: [],
    fixtureDirectories: [{ path: "tests/copied/source", owner: "tests/old/capture.mjs", sha256: "0".repeat(64) }],
  };
  const fileSystem = createFsFromVolume(Volume.fromJSON({
    "/package/integration-boundaries.json": JSON.stringify(boundaries),
  }));
  assert.deepEqual(loadBoundaries("/package", fileSystem), boundaries);
});
