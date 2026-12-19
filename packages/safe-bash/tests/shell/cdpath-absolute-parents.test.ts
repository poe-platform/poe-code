import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, renameFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "../../src/contracts/errors.js";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

for (const mode of ["-L", "-P"]) {
  test(`cd ${mode} shares deep absolute parents across distinct CDPATH siblings`, async t => {
    const counts: number[][] = [];
    for (const depth of [1, 32]) {
      const row: number[] = [];
      for (const misses of [1, 100, 200]) {
        const fs = createMemoryFuseFileSystem();
        const prefix = "/p".repeat(depth);
        await mkdirFusePath(fs, prefix, { recursive: true });
        await mkdirFusePath(fs, "/hit/job", { recursive: true });
        let lookups = 0;
        let retained = 0;
        const shell = new Shell({ fs: {
          ...fs,
          lookup: async (...args) => {
            lookups++;
            const entry = await fs.lookup(...args);
            retained++;
            return entry;
          },
          forget: async (ino, count) => { retained -= count; await fs.forget(ino, count); },
        } });
        try {
          const cdpath = [...Array.from({ length: misses }, (_, i) => `${prefix}/missing${i}`), "/hit"].join(":");
          const result = await shell.exec(`CDPATH=${cdpath}; cd ${mode} job`);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, "/hit/job\n");
          row.push(lookups);
        } finally { await shell.dispose(); }
        assert.equal(retained, 0);
      }
      counts.push(row);
    }
    t.diagnostic(`lookups by depth and sibling count: ${JSON.stringify(counts)}`);
    assert.deepEqual(counts.map(row => row.map(count => count - row[0]!)), [[0, 99, 199], [0, 99, 199]]);
    assert.deepEqual(counts[1]!.map((count, i) => count - counts[0]![i]!), [31, 31, 31]);
  });
}

for (const failure of ["cancel-parent", "cancel-leaf", "EIO", "limit", "cleanup"]) {
  test(`absolute CDPATH releases shared parents on ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/deep/prefix/hit/job", { recursive: true });
    const controller = new AbortController();
    const reason = new Error("stop absolute CDPATH search");
    let retained = 0;
    let cleanupFailed = false;
    const shell = new Shell({ fs: {
      ...fs,
      lookup: async (...args) => {
        const name = new TextDecoder().decode(args[1]);
        if (name === "missing" && failure === "EIO") throw new FsError("EIO");
        const entry = await fs.lookup(...args);
        retained++;
        if (name === "prefix" && failure === "cancel-parent" || name === "job" && failure === "cancel-leaf") controller.abort(reason);
        return entry;
      },
      forget: async (ino, count) => {
        retained -= count;
        await fs.forget(ino, count);
        if (failure === "cleanup" && !cleanupFailed) {
          cleanupFailed = true;
          throw new FsError("EIO");
        }
      },
    } });
    try {
      const pending = shell.exec("CDPATH=/deep/prefix/missing:/deep/prefix/hit; cd job", {
        signal: controller.signal, ...(failure === "limit" ? { limits: { maxCdProbes: 1 } } : {}),
      });
      if (failure.startsWith("cancel")) await assert.rejects(pending, error => error === reason);
      else {
        const result = await pending;
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, failure === "limit" ? /probe limit exceeded/ : /input\/output error/);
      }
    } finally { await shell.dispose(); }
    assert.equal(retained, 0);
  });
}

test("absolute CDPATH releases shared parents before the next command", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/deep/prefix/first/job", { recursive: true });
  await mkdirFusePath(fs, "/replacement/second/job", { recursive: true });
  const shell = new Shell({ fs, env: { CDPATH: "/deep/prefix/missing:/deep/prefix/first:/deep/prefix/second" } });
  t.after(() => shell.dispose());
  const session = shell.createSession();
  assert.equal((await session.exec("cd job")).stdout, "/deep/prefix/first/job\n");
  await renameFusePath(fs, "/deep/prefix", "/previous");
  await renameFusePath(fs, "/replacement", "/deep/prefix");
  const result = await session.exec("cd job");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "/deep/prefix/second/job\n");
});

for (const tracked of [true, false]) {
  for (const mutateAt of ["prefix", "missing"]) {
    test(`absolute CDPATH observes ${tracked ? "tracked" : "opaque"} parent replacement at ${mutateAt}`, async t => {
      const backing = createMemoryFuseFileSystem();
      await mkdirFusePath(backing, "/deep/prefix", { recursive: true });
      await mkdirFusePath(backing, "/replacement/hit/job", { recursive: true });
      const fs = tracked ? backing : new Proxy(backing, {
        get(target, key) { return key === "metadataRevision" ? undefined : Reflect.get(target, key); },
      });
      const lookup = backing.lookup;
      let changed = false;
      t.mock.method(backing, "lookup", async (...args: Parameters<typeof lookup>) => {
        try { return await lookup(...args); }
        finally {
          if (!changed && new TextDecoder().decode(args[1]) === mutateAt) {
            changed = true;
            await renameFusePath(backing, "/deep/prefix", "/previous");
            await renameFusePath(backing, "/replacement", "/deep/prefix");
          }
        }
      });
      const shell = new Shell({ fs, env: { CDPATH: "/deep/prefix/missing:/deep/prefix/hit" } });
      shell.use((_command, next) => next());
      t.after(() => shell.dispose());
      const result = await shell.exec("cd job");
      assert.equal(changed, true);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "/deep/prefix/hit/job\n");
    });
  }
}

for (const mode of ["-L", "-P"]) {
  for (const link of ["/deep/prefix/link", "/alias"]) {
    test(`absolute CDPATH ${mode} resolves ${link} symlinks in the full namespace`, async t => {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/deep/prefix", { recursive: true });
      await mkdirFusePath(fs, "/outside/job", { recursive: true });
      await symlinkFusePath(fs, link === "/alias" ? "/outside" : "../../outside", link);
      const confirmed: string[] = [];
      const shell = new Shell({ fs: {
        ...fs,
        confirmFollow: async proof => {
          assert.equal(proof.root, fs.root);
          assert.equal(proof.confined, false);
          confirmed.push(new TextDecoder().decode(proof.operand));
        },
      } });
      t.after(() => shell.dispose());
      const result = await shell.createSession().exec(`CDPATH=/deep/prefix/missing:${link}; cd ${mode} job`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `${link}/job\n`);
      assert.equal(result.state?.cwd, mode === "-P" ? "/outside/job" : `${link}/job`);
      assert.deepEqual(confirmed, [`${link}/job`]);
    });
  }
}

test("absolute CDPATH retains candidate ordering, leaf validation and path limits", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/deep/prefix/denied/job", { recursive: true });
  await mkdirFusePath(fs, "/deep/prefix/hit/job", { recursive: true });
  await writeFuseFile(fs, "/deep/prefix/file", new Uint8Array());
  const shell = new Shell({ fs: {
    ...fs,
    access: async (...args) => {
      if (new TextDecoder().decode((await fs.getpath!(args[0])).bytes()) === "/deep/prefix/denied/job") throw new FsError("EACCES");
      return fs.access(...args);
    },
  }, env: { CDPATH: "/deep/prefix/missing:/deep/prefix/file:/deep/prefix/denied:/deep/prefix/hit:/other" } });
  t.after(() => shell.dispose());
  const result = await shell.exec("cd job");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "/deep/prefix/hit/job\n");
  for (const pathLimits of [{ maxPathBytes: 12 }, { maxPathComponents: 3 }]) {
    const limited = new Shell({ fs: { ...fs, pathLimits }, env: { CDPATH: "/deep/prefix/hit" } });
    try {
      const direct = await limited.exec("cd /deep/prefix/hit/job");
      const searched = await limited.exec("cd job");
      assert.equal(searched.exitCode, 1);
      assert.equal(searched.stderr, direct.stderr);
    } finally { await limited.dispose(); }
  }
});
