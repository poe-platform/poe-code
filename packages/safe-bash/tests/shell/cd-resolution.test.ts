import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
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
        if (denied && new TextDecoder().decode((await fs.getpath!(args[0])).bytes()) === "/target") throw new FsError("EACCES");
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

for (const depth of [12, 24, 48, 96]) {
  test(`logical cd climbs ${depth} inherited parents within a linear work budget`, async t => {
    const fs = createMemoryFuseFileSystem();
    const cwd = `/${Array(depth).fill("a".repeat(36)).join("/")}`;
    await mkdirFusePath(fs, cwd, { recursive: true });
    const shell = new Shell({ fs, cwd });
    t.after(() => shell.dispose());
    const operand = "../".repeat(depth);
    const rawBytes = Buffer.byteLength(`${cwd}/${operand}`);

    const result = await shell.createSession().exec(`cd -L ${operand} && pwd`, {
      limits: { maxCdWork: 4 * rawBytes },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "/\n");
    assert.equal(result.state?.cwd, "/");
    assert.equal(result.state?.variables?.PWD, "/");
    assert.equal(result.state?.variables?.OLDPWD, cwd);

    const limited = await shell.createSession().exec(`cd -L ${operand}`, {
      limits: { maxCdWork: rawBytes },
    });
    assert.equal(limited.exitCode, 1);
    assert.equal(limited.stderr, "shell: line 1: cd: helper work limit exceeded\n");
    assert.equal(limited.state?.cwd, cwd);
  });
}

for (const depth of [16, 32, 64, 128]) {
  test(`logical cd validates ${depth} parent components with linear filesystem work`, async t => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, `/${"d/".repeat(depth)}`, { recursive: true });
    let lookups = 0;
    let forgotten = 0;
    const shell = new Shell({ fs: {
      ...fs,
      lookup: async (...args) => { lookups++; return fs.lookup(...args); },
      forget: async (ino, count) => { forgotten += count; await fs.forget(ino, count); },
    } });
    try {
      const result = await shell.exec(`cd -L /${"d/".repeat(depth)}${"../".repeat(depth)} && pwd`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "/\n");
      t.diagnostic(`${lookups} lookups for depth ${depth}`);
      assert.ok(lookups <= depth * 2, `${lookups} lookups for depth ${depth}`);
    } finally {
      await shell.dispose();
    }
    assert.equal(forgotten, lookups);
  });
}

for (const [operand, diagnostic] of [
  ["/a/link/../../a/child/../..", ""],
  ["/a/link/../../a/missing/../..", "No such file or directory"],
  ["/a/link/../../a/file/../..", "Not a directory"],
  ["/a/link/../../a/dangling/../..", "No such file or directory"],
] as const) {
  test(`logical cd revalidates new components after ascending: ${operand}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/a/child", { recursive: true });
    await mkdirFusePath(fs, "/target/deep", { recursive: true });
    await symlinkFusePath(fs, "/target/deep", "/a/link");
    await symlinkFusePath(fs, "/missing", "/a/dangling");
    await writeFuseFile(fs, "/a/file", new Uint8Array());
    let retained = 0;
    const shell = new Shell({ fs: {
      ...fs,
      lookup: async (...args) => { const entry = await fs.lookup(...args); retained++; return entry; },
      forget: async (ino, count) => { retained -= count; await fs.forget(ino, count); },
    } });
    try {
      const result = await shell.createSession().exec(`cd -L ${operand}`);
      assert.equal(result.exitCode, diagnostic ? 1 : 0);
      assert.equal(result.stderr, diagnostic ? `shell: line 1: cd: ${operand}: ${diagnostic}\n` : "");
      assert.equal(result.stdout, "");
      assert.equal(result.state?.cwd, "/");
    } finally {
      await shell.dispose();
    }
    assert.equal(retained, 0);
  });
}

test("logical cd releases validation lookups on cancellation", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/a/b/c", { recursive: true });
  const controller = new AbortController();
  const reason = new Error("stop directory validation");
  let retained = 0;
  const shell = new Shell({ fs: {
    ...fs,
    lookup: async (...args) => {
      const entry = await fs.lookup(...args);
      if (++retained === 2) controller.abort(reason);
      return entry;
    },
    forget: async (ino, count) => { retained -= count; await fs.forget(ino, count); },
  } });
  try {
    await assert.rejects(shell.exec("cd -L /a/b/c/../../..", { signal: controller.signal }), error => error === reason);
  } finally {
    await shell.dispose();
  }
  assert.equal(retained, 0);
});
