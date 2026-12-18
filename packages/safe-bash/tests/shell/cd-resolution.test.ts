import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, FsError } from "../../src/index.js";

test("cd resolves each target once and releases its lookup references", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/a/b/c/d", { recursive: true });
  let lookups = 0;
  let forgotten = 0;
  let accesses = 0;
  const shell = new Shell({
    cwd: "/a/b/c/d",
    fs: {
      ...fs,
      lookup: async (...args) => { lookups++; return fs.lookup(...args); },
      forget: async (ino, count) => { forgotten += count; await fs.forget(ino, count); },
      access: async (...args) => { accesses++; await fs.access(...args); },
    },
  });
  try {
    const result = await shell.exec("for i in {1..100}; do cd .; done");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(accesses, 100);
    assert.equal(lookups, 404);
  } finally {
    await shell.dispose();
  }
  assert.equal(forgotten, lookups);
});

for (const mode of ["-L", "-P"]) {
  test(`cd ${mode} preserves symlink spelling and releases denied targets`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/target");
    await symlinkFusePath(fs, "/target", "/alias");
    let lookups = 0;
    let forgotten = 0;
    let denied = false;
    const shell = new Shell({ fs: {
      ...fs,
      lookup: async (...args) => { lookups++; return fs.lookup(...args); },
      forget: async (ino, count) => { forgotten += count; await fs.forget(ino, count); },
      access: async (...args) => {
        if (denied && new TextDecoder().decode((await fs.getpath(args[0])).bytes()) === "/target") throw new FsError("EACCES");
        await fs.access(...args);
      },
    } });
    try {
      const entered = await shell.createSession().exec(`cd ${mode} /alias`);
      assert.equal(entered.exitCode, 0);
      assert.equal(entered.stderr, "");
      assert.equal(entered.stdout, "");
      assert.equal(entered.state?.cwd, mode === "-L" ? "/alias" : "/target");
      denied = true;
      const rejected = await shell.exec(`cd ${mode} /alias`);
      assert.equal(rejected.exitCode, 1);
      assert.equal(rejected.stdout, "");
      assert.equal(rejected.stderr, "shell: line 1: cd: /alias: Permission denied\n");
    } finally {
      await shell.dispose();
    }
    assert.equal(forgotten, lookups);
  });
}

for (const [logicalExists, cdpath] of [[false, false], [true, false], [false, true]]) {
  test(`logical cd retries the physical operand only when its target is missing (logicalExists=${logicalExists}, CDPATH=${cdpath})`, async t => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work/dir/sub", { recursive: true });
    await mkdirFusePath(fs, "/work/other");
    await symlinkFusePath(fs, "dir/sub", "/work/deep");
    if (logicalExists) await mkdirFusePath(fs, "/other");
    const shell = new Shell({ fs, cwd: "/work" });
    t.after(() => shell.dispose());

    const result = await shell.createSession().exec(`${cdpath ? "CDPATH=/work; " : ""}cd deep/../../other`);
    const destination = logicalExists ? "/other" : "/work/other";
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, cdpath ? `${destination}\n` : "");
    assert.equal(result.state?.variables?.PWD, destination);
    assert.equal(result.state?.variables?.OLDPWD, "/work");
    assert.equal(result.state?.cwd, destination);
  });
}

test("physical cd fallback shares the logical lookup probe budget", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/dir/sub", { recursive: true });
  await mkdirFusePath(fs, "/work/other");
  await symlinkFusePath(fs, "dir/sub", "/work/deep");
  const shell = new Shell({ fs, cwd: "/work" });
  t.after(() => shell.dispose());

  const result = await shell.createSession().exec("cd deep/../../other", { limits: { maxCdProbes: 1 } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "shell: line 1: cd: probe limit exceeded\n");
  assert.equal(result.stdout, "");
  assert.equal(result.state?.cwd, "/work");
});
