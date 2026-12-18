import assert from "node:assert/strict";
import { test } from "node:test";
import { FsError, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

for (const initialize of ["", "exec 4>/log; exec 4>&-;", "exec 4>/log;", "exec 4>>/log;", "exec 4>/log; exec 5>&4; exec 4>&-;"]) {
  test(`idle descriptors preserve negative PATH caching: ${initialize}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/tools");
    const lookup = t.mock.method(fs, "lookup");
    const shell = new Shell({ fs, cwd: "/", env: { PATH: "/tools" } });
    t.after(() => shell.dispose());
    const result = await shell.exec(`${initialize} for i in {1..100}; do command -v absent; done`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(lookup.mock.calls.filter(call => new TextDecoder().decode(call.arguments[1]) === "absent").length, 1);
  });
}

test("opening a persistent output invalidates its previous PATH miss", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/", env: { PATH: "/" } });
  t.after(() => shell.dispose());
  const result = await shell.exec("command -v fresh; exec 4>/fresh; source fresh; exec 4>&-");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal((await readFuseFile(fs, "/fresh")).length, 0);
});

for (const redirect of [">/missing/log", ">/log"]) {
  test(`failed output opens restore PATH caching: ${redirect}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/log", new Uint8Array());
    const lookup = t.mock.method(fs, "lookup");
    const shell = new Shell({ fs, cwd: "/", env: { PATH: "/" } });
    t.after(() => shell.dispose());
    const result = await shell.exec(`set -C; command -v absent; exec 4${redirect}; command -v absent; command -v absent`);
    assert.equal(result.exitCode, 1);
    assert.notEqual(result.stderr, "");
    assert.equal(lookup.mock.calls.filter(call => new TextDecoder().decode(call.arguments[1]) === "absent").length, 2);
  });
}

for (const fail of [false, true]) {
  test(`descriptor release invalidates cached misses and restores caching, failure=${fail}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const release = fs.release.bind(fs);
    let published = false;
    t.mock.method(fs, "release", async (...args: Parameters<typeof release>) => {
      await release(...args);
      if (published) return;
      published = true;
      await writeFuseFile(fs, "/tool", new TextEncoder().encode(":"), { mode: 0o755 });
      if (fail) throw new FsError("ENOSPC", { syscall: "release" });
    });
    const lookup = t.mock.method(fs, "lookup");
    const shell = new Shell({ fs, cwd: "/", env: { PATH: "/" } });
    t.after(() => shell.dispose());
    const result = await shell.exec("exec 4>/log; command -v tool; exec 4>&-; command -v tool; command -v absent; command -v absent");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "/tool\n");
    if (fail) assert.match(result.stderr, /ENOSPC/);
    else assert.equal(result.stderr, "");
    assert.equal(lookup.mock.calls.filter(call => new TextDecoder().decode(call.arguments[1]) === "absent").length, 1);
  });
}

test("a PATH probe overlapping a background output open cannot cache an old miss", async t => {
  const fs = createMemoryFuseFileSystem();
  let opening!: () => void;
  let missed!: () => void;
  let created!: () => void;
  const openStarted = new Promise<void>(resolve => { opening = resolve; });
  const probeMissed = new Promise<void>(resolve => { missed = resolve; });
  const fileCreated = new Promise<void>(resolve => { created = resolve; });
  const create = fs.create!.bind(fs);
  t.mock.method(fs as Required<Pick<typeof fs, "create">>, "create", async (...args: Parameters<typeof create>) => {
    if (new TextDecoder().decode(args[1]) !== "log") return create(...args);
    opening();
    await probeMissed;
    await writeFuseFile(fs, "/tool", new TextEncoder().encode(":"), { mode: 0o755 });
    created();
    return create(...args);
  });
  const lookup = fs.lookup.bind(fs);
  let first = true;
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    if (!first || new TextDecoder().decode(args[1]) !== "tool") return lookup(...args);
    first = false;
    await openStarted;
    try { return await lookup(...args); }
    catch (error) {
      missed();
      await fileCreated;
      throw error;
    }
  });
  const shell = new Shell({ fs, backgroundJobs: true, cwd: "/", env: { PATH: "/" } });
  t.after(() => shell.dispose());
  const result = await shell.exec("exec 4>/log & command -v tool; command -v tool; wait");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "/tool\n");
  assert.equal(result.stderr, "");
});
