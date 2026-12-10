import { mkdirFusePath, readFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { createTreeCommand } from "safe-bash-command-tree/tree";
import { createDuCommand } from "safe-bash-command-du/du";
import { createSearchCommands } from "../../src/commands/search/index.js";
import { createChmodCommand } from "../../src/commands/metadata/chmod.js";
import { createDiffPatchCommands } from "../../src/commands/diff-patch/index.js";
import { createNodeRegexProvider } from "../../src/commands/regex-execution/client.js";
import { createTarCommand } from "../../src/commands/archive/index.js";
import { MoveBudget, moveAcrossDevices } from "../../src/commands/move.js";
import { fixture, run } from "./helpers.js";

const routes = [
  { name: "tree", args: ["sub"], commands: [createTreeCommand({ limits: { maxDirectoryEntries: 2 } })], cap: 2 },
  { name: "du", args: ["--apparent-size", "sub"], commands: [createDuCommand({ limits: { maxDirectoryEntries: 2 } })], cap: 2 },
  { name: "rg", args: ["-F", "x", "sub"], commands: createSearchCommands({ maxFiles: 3, regexExecutor: createNodeRegexProvider() }), cap: 2 },
  { name: "chmod", args: ["-R", "755", "sub"], commands: [createChmodCommand({ limits: { maxEntries: 3 } })], cap: 2 },
  { name: "diff", args: ["sub", "other"], commands: createDiffPatchCommands({ maxFiles: 3 }), cap: 2 },
  { name: "tar", args: ["--format=ustar", "-cf", "-", "sub"], commands: [createTarCommand({ limits: { maxMembers: 3 } })], cap: 2 },
];

for (const route of routes) for (const honors of [true, false]) {
  test(`${route.name} bounds native directory pages before provider work (honors=${honors})`, async () => {
    const fs = await fixture(Object.fromEntries(Array.from({ length: 64 }, (_, index) => [`sub/${index}`, "x\n"])));
    await mkdirFusePath(fs, "/work/other");
    const core = fs, read = core.readdir, release = core.releasedir;
    const calls: number[] = [];
    let closed = 0;
    core.readdir = async (...args) => {
      calls.push(args[3]);
      assert.equal(args[3], route.cap + 1);
      return read(args[0], args[1], args[2], honors ? args[3] : 64, args[4]);
    };
    core.releasedir = async (...args) => { closed++; return release(...args); };
    let result;
    try {
      result = await run(route.name, route.args, { fs, commands: route.commands });
    } catch (error) {
      assert.equal(route.name, "tree");
      assert.equal((error as { code?: string }).code, honors ? "EFBIG" : "EIO");
    }
    if (result) {
      assert.notEqual(result.exitCode, 0);
      assert.match(result.stderr, honors ? /limit exceeded|EFBIG/u : /EIO|input\/output/u);
    }
    assert.deepEqual(calls, [route.cap + 1]);
    assert.equal(closed, 1);
  });
}

test("diff admits matching native directory names once and releases both handles", async () => {
  const fs = await fixture({ "sub/a": "x\n", "sub/b": "x\n", "other/a": "x\n", "other/b": "x\n" });
  const core = fs, read = core.readdir, release = core.releasedir;
  const caps: number[] = [], counts: number[] = [];
  let closed = 0;
  core.readdir = async (...args) => {
    caps.push(args[3]);
    const page = await read(...args);
    counts.push(page.entries.length);
    return page;
  };
  core.releasedir = async (...args) => { closed++; return release(...args); };
  const result = await run("diff", ["sub", "other"], { fs, commands: createDiffPatchCommands({ maxFiles: 3 }) });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.deepEqual(caps, [3, 3]);
  assert.deepEqual(counts, [2, 2]);
  assert.equal(closed, 2);
});

test("diff stops and releases an over-limit native directory before inspecting children", async () => {
  const fs = await fixture({ "sub/a": "x\n", "sub/b": "x\n", "sub/c": "x\n", "other/a": "x\n" });
  const core = fs, lookup = core.lookup, read = core.readdir, release = core.releasedir;
  const names: string[] = [];
  let yielded = 0, closed = 0;
  core.lookup = async (...args) => { names.push(new TextDecoder().decode(args[1])); return lookup(...args); };
  core.readdir = async (...args) => { const page = await read(...args); yielded += page.entries.length; return page; };
  core.releasedir = async (...args) => { closed++; return release(...args); };
  const result = await run("diff", ["sub", "other"], { fs, commands: createDiffPatchCommands({ maxFiles: 3 }) });
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /limit exceeded|EFBIG/u);
  assert.equal(result.stdout, "");
  assert.equal(yielded, 3);
  assert.equal(closed, 1);
  assert.ok(names.length > 0);
  assert.ok(names.every(name => !["a", "b", "c"].includes(name)), JSON.stringify(names));
});

test("cross-device move traverses native directories without a default quota", async () => {
  const fs = await fixture({ "sub/a": "x", "sub/nested/b": "y" });
  const controller = new AbortController();
  const { context } = await run("true", [], { fs, signal: controller.signal });
  const core = fs, read = core.readdir;
  const budget = new MoveBudget(context.signal);
  const paths: string[] = [];
  core.readdir = async (...args) => {
    assert.equal(args[3], 128);
    assert.equal(args[4]?.signal, context.signal);
    paths.push(new TextDecoder().decode((await core.getpath!(args[0])).bytes()));
    return read(...args);
  };
  assert.equal(await moveAcrossDevices(context, "/work/sub", "/work/dest", false, budget), true);
  assert.deepEqual(paths, ["/work/sub", "/work/sub/nested"]);
  assert.deepEqual(await readFuseFile(fs, "/work/dest/a"), new TextEncoder().encode("x"));
  assert.deepEqual(await readFuseFile(fs, "/work/dest/nested/b"), new TextEncoder().encode("y"));
  await assert.rejects(statFusePath(fs, "/work/sub", {followFinal:false}), { code: "ENOENT" });
  const reason = new Error("cancelled traversal");
  controller.abort(reason);
  await assert.rejects(budget.step(), error => error === reason);
});

test("cross-device move cancels native directory traversal before publication", async () => {
  const fs = await fixture({ "sub/nested/a": "x" });
  const controller = new AbortController();
  const { context } = await run("true", [], { fs, signal: controller.signal });
  const core = fs, read = core.readdir, release = core.releasedir;
  const reason = new Error("stop directory traversal");
  const paths: string[] = [];
  let closed = 0;
  core.readdir = async (...args) => {
    assert.equal(args[4]?.signal, controller.signal);
    paths.push(new TextDecoder().decode((await core.getpath!(args[0])).bytes()));
    const page = await read(...args);
    controller.abort(reason);
    return page;
  };
  core.releasedir = async (...args) => { closed++; return release(...args); };
  await assert.rejects(moveAcrossDevices(context, "/work/sub", "/work/dest", false, new MoveBudget(controller.signal)), error => error === reason);
  assert.deepEqual(paths, ["/work/sub"]);
  assert.equal(closed, 1);
  assert.deepEqual(await readFuseFile(fs, "/work/sub/nested/a"), new TextEncoder().encode("x"));
  await assert.rejects(statFusePath(fs, "/work/dest", {followFinal:false}), { code: "ENOENT" });
});

for (const route of routes.filter(route => route.name !== "diff")) {
  test(`${route.name} accepts a listing exactly at the cap`, async () => {
    const fs = await fixture({ "sub/a": "x\n", "sub/b": "x\n" });
    const result = await run(route.name, route.args, { fs, commands: route.commands });
    assert.equal(result.exitCode, 0, result.stderr);
  });
}

for (const create of [createTreeCommand, createDuCommand]) {
  test(`${create.name} derives the cap from total entries when the per-directory limit is infinite`, async () => {
    const fs = await fixture({ "sub/a": "x", "sub/b": "x" });
    const core = fs, read = core.readdir;
    const caps: number[] = [];
    core.readdir = async (...args) => { caps.push(args[3]); return read(...args); };
    const command = create({ limits: { maxEntries: 3 } });
    const args = command.name === "du" ? ["--apparent-size", "sub"] : ["sub"];
    assert.equal((await run(command.name, args, { fs, commands: [command] })).exitCode, 0);
    assert.deepEqual(caps, [3]);
  });
}

for (const route of [
  { name: "tree", commands: [createTreeCommand({ limits: { maxEntries: 1 } })] },
  { name: "du", commands: [createDuCommand({ limits: { maxEntries: 1 } })] },
  { name: "rg", commands: createSearchCommands({ maxFiles: 1, regexExecutor: createNodeRegexProvider() }) },
  { name: "chmod", commands: [createChmodCommand({ limits: { maxEntries: 1 } })] },
]) {
  test(`${route.name} admits an empty directory with zero entries remaining`, async () => {
    const fs = await fixture();
    await mkdirFusePath(fs, "/work/sub");
    const core = fs, read = core.readdir;
    core.readdir = async (...args) => { assert.equal(args[3], 1); return read(...args); };
    const args = route.name === "rg" ? ["--files", "sub"] : route.name === "chmod" ? ["-R", "755", "sub"] : route.name === "du" ? ["--apparent-size", "sub"] : ["sub"];
    const result = await run(route.name, args, { fs, commands: route.commands });
    assert.equal(result.exitCode, route.name === "rg" ? 1 : 0, result.stderr);
  });
}
