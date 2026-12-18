import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, FsError } from "../../src/index.js";

for (const mode of ["-L", "-P"]) {
  test(`cd ${mode} pays cwd traversal once across relative CDPATH misses`, async t => {
    const counts: number[][] = [];
    for (const depth of [2, 32]) {
      const row: number[] = [];
      for (const misses of [0, 32, 256]) {
        const fs = createMemoryFuseFileSystem();
        const cwd = "/d".repeat(depth);
        await mkdirFusePath(fs, `${cwd}/last/job`, { recursive: true });
        let lookups = 0;
        let retained = 0;
        const shell = new Shell({ cwd, fs: {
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
          const cdpath = [...Array.from({ length: misses }, (_, i) => `missing${i}`), "last"].join(":");
          const result = await shell.createSession().exec(`CDPATH=${cdpath}; cd ${mode} job`);
          assert.equal(result.exitCode, 0);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, mode === "-P" ? "last/job\n" : `${cwd}/last/job\n`);
          assert.equal(result.state?.cwd, `${cwd}/last/job`);
          row.push(lookups);
        } finally {
          await shell.dispose();
        }
        assert.equal(retained, 0);
      }
      counts.push(row);
    }
    t.diagnostic(JSON.stringify(counts));
    assert.deepEqual(counts.map(row => row.map(count => count - row[0]!)), [[0, 32, 256], [0, 32, 256]]);
    assert.equal(counts[1]![2]! - counts[0]![2]!, counts[1]![0]! - counts[0]![0]!);
  });
}

for (const mode of ["-L", "-P"]) {
  for (const [cwd, cdpath, target, destination, physicalDestination, printed, diagnostic] of [
    ["/work", "missing:first:last", "job", "/work/first/job", "/work/first/job", "first/job", ""],
    ["/work", "missing::last", "job", "/work/job", "/work/job", "", ""],
    ["/work", "missing:/outside:last", "job", "/outside/job", "/outside/job", "/outside/job", ""],
    ["/work", "missing:relative:last", "job", "/work/relative/job", "/outside/job", "relative/job", ""],
    ["/work", "missing:absolute:last", "job", "/work/absolute/job", "/outside/job", "absolute/job", ""],
    ["/work", "missing:../outside:last", "job", "/outside/job", "/outside/job", "../outside/job", ""],
    ["/work", "missing:last", "job/..", "/work/last", "/work/last", "last/job/..", ""],
    ["/alias", "missing:last", "job", "/alias/last/job", "/work/last/job", "last/job", ""],
    ["/work", "missing:file:denied:last", "job", "/work/last/job", "/work/last/job", "last/job", ""],
    ["/work", "missing:loop:last", "job", "/work", "/work", "", "Too many levels of symbolic links"],
    ["/work", "missing:last", "absent", "/work", "/work", "", "No such file or directory"],
  ] as const) {
    test(`cd ${mode} preserves relative search ${cwd} ${cdpath} ${target}`, async () => {
      const fs = createMemoryFuseFileSystem();
      for (const directory of ["/work/job", "/work/first/job", "/work/last/job", "/work/denied/job", "/outside/job"]) {
        await mkdirFusePath(fs, directory, { recursive: true });
      }
      await symlinkFusePath(fs, "/work", "/alias");
      await symlinkFusePath(fs, "/outside", "/work/absolute");
      await symlinkFusePath(fs, "../outside", "/work/relative");
      await symlinkFusePath(fs, "loop", "/work/loop");
      await writeFuseFile(fs, "/work/file", new Uint8Array());
      let retained = 0;
      const shell = new Shell({ cwd, fs: {
        ...fs,
        lookup: async (...args) => { const entry = await fs.lookup(...args); retained++; return entry; },
        forget: async (ino, count) => { retained -= count; await fs.forget(ino, count); },
        access: async (...args) => {
          if (new TextDecoder().decode((await fs.getpath!(args[0])).bytes()) === "/work/denied/job") throw new FsError("EACCES");
          return fs.access(...args);
        },
      } });
      try {
        const result = await shell.createSession().exec(`CDPATH=${cdpath}; cd ${mode} ${target}`);
        assert.equal(result.exitCode, diagnostic ? 1 : 0);
        assert.equal(result.stderr, diagnostic ? `shell: line 1: cd: ${target}: ${diagnostic}\n` : "");
        assert.equal(result.stdout, printed ? `${mode === "-P" ? printed : destination}\n` : "");
        assert.equal(result.state?.cwd, mode === "-P" ? physicalDestination : destination);
      } finally {
        await shell.dispose();
      }
      assert.equal(retained, 0);
    });
  }
}

for (const failure of ["cancel", "EIO", "limit"]) {
  test(`relative CDPATH releases cwd on ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work/deep", { recursive: true });
    const controller = new AbortController();
    const reason = new Error("stop CDPATH search");
    let retained = 0;
    const shell = new Shell({ cwd: "/work/deep", fs: {
      ...fs,
      lookup: async (...args) => {
        if (new TextDecoder().decode(args[1]) === "missing") {
          if (failure === "cancel") controller.abort(reason);
          if (failure === "EIO") throw new FsError("EIO");
        }
        const entry = await fs.lookup(...args);
        retained++;
        return entry;
      },
      forget: async (ino, count) => { retained -= count; await fs.forget(ino, count); },
    } });
    try {
      const pending = shell.exec("CDPATH=missing:last; cd job", { signal: controller.signal, limits: { maxCdProbes: 1 } });
      if (failure === "cancel") await assert.rejects(pending, error => error === reason);
      else {
        const result = await pending;
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, failure === "EIO" ? "shell: line 1: EIO: input/output error '/work/deep/missing/job'\n" : "shell: line 1: cd: probe limit exceeded\n");
      }
    } finally {
      await shell.dispose();
    }
    assert.equal(retained, 0);
  });
}

for (const pathLimits of [{ maxPathBytes: 20 }, { maxPathComponents: 3 }]) {
  test(`relative CDPATH preserves full filesystem path limits ${JSON.stringify(pathLimits)}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work/deep/prefix/job", { recursive: true });
    const shell = new Shell({ cwd: "/work/deep", fs: { ...fs, pathLimits } });
    t.after(() => shell.dispose());
    const absolute = await shell.exec("CDPATH=/work/deep/prefix; cd job");
    const relative = await shell.exec("CDPATH=prefix; cd job");
    assert.equal(absolute.exitCode, 1);
    assert.equal(relative.exitCode, absolute.exitCode);
    assert.equal(relative.stderr, absolute.stderr);
    assert.equal(relative.stdout, absolute.stdout);
  });
}

test("relative CDPATH preserves full symlink follow confirmation", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/last/job", { recursive: true });
  await mkdirFusePath(fs, "/outside/job", { recursive: true });
  await symlinkFusePath(fs, "/outside", "/work/link");
  let retained = 0;
  const confirmed: string[] = [];
  const shell = new Shell({ cwd: "/work", fs: {
    ...fs,
    lookup: async (...args) => { const entry = await fs.lookup(...args); retained++; return entry; },
    forget: async (ino, count) => { retained -= count; await fs.forget(ino, count); },
    confirmFollow: async proof => {
      assert.equal(proof.root, fs.root);
      assert.equal(proof.confined, false);
      confirmed.push(new TextDecoder().decode(proof.operand));
      throw new FsError("EACCES");
    },
  } });
  try {
    const result = await shell.createSession().exec("CDPATH=missing:link:last; cd job");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "/work/last/job\n");
    assert.equal(result.state?.cwd, "/work/last/job");
    assert.deepEqual(confirmed, ["/work/link/job"]);
  } finally {
    await shell.dispose();
  }
  assert.equal(retained, 0);
});
