import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

for (const count of [1, 100]) {
  test(`missing local hashes add no directory walks for ${count} names`, async t => {
    const fs = createMemoryFuseFileSystem();
    const cwd = "/d".repeat(32);
    await mkdirFusePath(fs, cwd, { recursive: true });
    const shell = new Shell({ fs, cwd, env: { PATH: ".:/bin" } });
    t.after(() => shell.dispose());
    const counters = (["lookup", "forget"] as const).map(method => t.mock.method(fs, method));
    const names = Array.from({ length: count }, (_, index) => `job${index}`);
    let baseline: number[] | undefined;
    for (const hashed of [false, true]) {
      for (const counter of counters) counter.mock.resetCalls();
      const setup = hashed ? names.map(name => `hash -p ./${name} ${name};`).join(" ") : "";
      const result = await shell.exec(`${setup} command -v ${names.join(" ")}`);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      const calls = counters.map(counter => counter.mock.callCount());
      t.diagnostic(`${hashed ? "hashed" : "unhashed"}: ${calls[0]} lookups, ${calls[1]} forgets`);
      baseline ??= calls;
      for (const [index, callsForMethod] of calls.entries()) {
        assert.ok(callsForMethod <= baseline[index]!, "stale hashes must not add directory walks");
      }
    }
  });
}

test("missing local hash searches PATH after changing cwd", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await mkdirFusePath(fs, "/other");
  await mkdirFusePath(fs, "/bin");
  for (const path of ["/work/job", "/bin/job"]) {
    await writeFuseFile(fs, path, new TextEncoder().encode(":"), { mode: 0o755 });
  }
  const shell = new Shell({ fs, cwd: "/work", env: { PATH: ".:/bin" } });
  t.after(() => shell.dispose());
  const result = await shell.exec("hash -p ./job job; command -v job; cd /other; command -v job; cd /work; command -v job");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "./job\n/bin/job\n./job\n");
  assert.equal(result.stderr, "");
});

for (const [target, expected] of [
  ["./job", "/bin/job"],
  ["./same/job", "/bin/job"],
  ["../work/job", "/bin/job"],
  ["./other/job", "./other/job"],
  ["./away/job", "./away/job"],
]) {
  test(`missing hashed ${target} compares its parent with cwd`, async t => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work/other", { recursive: true });
    await mkdirFusePath(fs, "/elsewhere");
    await mkdirFusePath(fs, "/bin");
    await symlinkFusePath(fs, "/work", "/work/same");
    await symlinkFusePath(fs, "/elsewhere", "/work/away");
    await writeFuseFile(fs, "/bin/job", new TextEncoder().encode(":"), { mode: 0o755 });
    const shell = new Shell({ fs, cwd: "/work", env: { PATH: ".:/bin" } });
    t.after(() => shell.dispose());
    const result = await shell.exec(`hash -p ${target} job; command -v job`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, `${expected}\n`);
    assert.equal(result.stderr, "");
  });
}
