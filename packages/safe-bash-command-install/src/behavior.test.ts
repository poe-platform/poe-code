import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "safe-bash-contracts";
import { resolveFusePath } from "@poe-code/safe-fs/runtime-core";
import { run, seed } from "./test-helpers.js";


test("copies exact bytes, replaces destination inode and applies default mode", async () => {
  const fs = await seed();
  await fs.writeFile("/target", Uint8Array.of(1, 2, 3, 4, 5, 6));
  const before = await fs.stat("/target");
  assert.deepEqual(await run(["-v", "source", "target"], fs.fuse!), { exitCode: 0, stdout: "removed 'target'\n'source' -> 'target'\n", stderr: "" });
  const after = await fs.stat("/target");
  assert.deepEqual(await fs.readFile("/target"), await fs.readFile("/source"));
  assert.equal(after.mode & 0o7777, 0o755);
  assert.notEqual(after.ino, before.ino);
  assert.equal(after.uid, 0);
  assert.equal(after.gid, 0);
});

for (const [mode, fileMode, directoryMode] of [["640", 0o640, 0o640], ["u=rw,g=u,o=g", 0o666, 0o666], ["a+X", 0, 0o111], ["+755", 0o755, 0o755], ["-755", 0, 0], ["=", 0, 0], ["u+x,g+X", 0o110, 0o110]] as const) {
  test(`install mode starts at zero: ${mode}`, async () => {
    const fs = await seed();
    assert.equal((await run(["-m", mode, "source", "target"], fs.fuse!)).exitCode, 0);
    assert.equal((await fs.stat("/target")).mode & 0o7777, fileMode);
    assert.equal((await run(["-d", "-m", mode, "dir"], fs.fuse!)).exitCode, 0);
    assert.equal((await fs.stat("/dir")).mode & 0o7777, directoryMode);
  });
}

test("-d and -D create parents as 0755, applying requested mode only to targets", async () => {
  const fs = await seed();
  assert.equal((await run(["-dv", "-m700", "new/sub"], fs.fuse!)).stdout, "install: creating directory 'new'\ninstall: creating directory 'new/sub'\n");
  assert.equal((await fs.stat("/new")).mode & 0o7777, 0o755);
  assert.equal((await fs.stat("/new/sub")).mode & 0o7777, 0o700);
  assert.equal((await run(["-Dv", "-m600", "source", "path/to/file"], fs.fuse!)).stdout, "install: creating directory 'path'\ninstall: creating directory 'path/to'\n'source' -> 'path/to/file'\n");
  assert.equal((await fs.stat("/path/to")).mode & 0o7777, 0o755);
  assert.equal((await fs.stat("/path/to/file")).mode & 0o7777, 0o600);
});

test("target directory options, option permutation, -- and source errors", async () => {
  const fs = await seed();
  assert.equal((await run(["source", "-Dt", "new/dir"], fs.fuse!)).exitCode, 0);
  assert.deepEqual(await fs.readFile("/new/dir/source"), await fs.readFile("/source"));
  assert.equal((await run(["-tnew/dir", "missing", "source"], fs.fuse!)).exitCode, 1);
  assert.equal((await run(["-T", "source", "new/dir"], fs.fuse!)).exitCode, 1);
  assert.equal((await run(["--", "source", "-file"], fs.fuse!)).exitCode, 0);
  assert.equal((await fs.stat("/-file")).size, 5);
});

test("source symlinks are followed; destination links replaced, referent untouched", async () => {
  const fs = await seed();
  await fs.writeFile("/referent", Uint8Array.of(7));
  await fs.symlink!("source", "/input-link");
  await fs.symlink!("referent", "/output-link");
  assert.equal((await run(["input-link", "output-link"], fs.fuse!)).exitCode, 0);
  assert.equal((await fs.lstat("/output-link")).type, "file");
  assert.deepEqual(await fs.readFile("/referent"), Uint8Array.of(7));
  await fs.symlink!("missing", "/dangling");
  assert.equal((await run(["source", "dangling"], fs.fuse!)).exitCode, 0);
  await assert.rejects(fs.stat("/missing"), { code: "ENOENT" });
});

test("same directory entry is rejected; distinct hardlink entry is safely replaced", async () => {
  const fs = await seed();
  await fs.link!("/source", "/hard");
  assert.equal((await run(["source", "source"], fs.fuse!)).stderr, "install: 'source' and 'source' are the same file\n");
  assert.equal((await run(["source", "hard"], fs.fuse!)).exitCode, 0);
  assert.notEqual((await fs.stat("/hard")).ino, (await fs.stat("/source")).ino);
  assert.equal((await fs.stat("/source")).size, 5);
});

test("simple and numbered backups preserve old bytes and identity", async () => {
  const fs = await seed();
  await fs.writeFile("/target", Uint8Array.of(7, 8));
  const before = await fs.stat("/target");
  assert.equal((await run(["-bv", "source", "target"], fs.fuse!)).stdout, "'source' -> 'target' (backup: 'target~')\n");
  assert.equal((await fs.stat("/target~")).ino, before.ino);
  assert.deepEqual(await fs.readFile("/target~"), Uint8Array.of(7, 8));
  await fs.writeFile("/target.~2~", Uint8Array.of(9));
  const second = await fs.stat("/target");
  assert.equal((await run(["--backup=existing", "source", "target"], fs.fuse!)).exitCode, 0);
  assert.equal((await fs.stat("/target.~3~")).ino, second.ino);
  assert.deepEqual(await fs.readFile("/target.~2~"), Uint8Array.of(9));
});

test("suffix enables backups and environment controls backup defaults", async () => {
  const fs = await seed();
  await fs.writeFile("/target", Uint8Array.of(1));
  assert.equal((await run(["-S.old", "source", "target"], fs.fuse!)).exitCode, 0);
  assert.deepEqual(await fs.readFile("/target.old"), Uint8Array.of(1));
  assert.equal((await run(["-b", "source", "target"], fs.fuse!, {}, { env: { SIMPLE_BACKUP_SUFFIX: ".save", VERSION_CONTROL: "simple" } })).exitCode, 0);
  assert.equal((await fs.stat("/target.save")).size, 5);
});

test("preserve timestamps uses pre-copy source timestamps", async () => {
  const fs = await seed();
  assert.equal((await run(["-p", "source", "target"], fs.fuse!)).exitCode, 0);
  const target = await fs.stat("/target");
  assert.equal(target.atimeMs, 1000);
  assert.equal(target.mtimeMs, 2000);
});

test("compare preserves matching inode and modification time but replaces changed content/mode", async () => {
  const fs = await seed();
  await run(["source", "target"], fs.fuse!);
  const before = await fs.stat("/target");
  assert.equal((await run(["-Cv", "source", "target"], fs.fuse!)).stdout, "");
  assert.equal((await fs.stat("/target")).ino, before.ino);
  assert.equal((await fs.stat("/target")).mtimeMs, before.mtimeMs);
  await fs.chmod!("/target", 0o644);
  assert.equal((await run(["-C", "source", "target"], fs.fuse!)).exitCode, 0);
  assert.notEqual((await fs.stat("/target")).ino, before.ino);
});

test("ownership hooks run before chmod; names and numeric IDs resolve explicitly", async () => {
  const fs = await seed(), calls: string[] = [];
  const core = fs.fuse!;
  const owners = new Map<object, { uid: number; gid: number }>();
  const retained: Awaited<ReturnType<typeof resolveFusePath>>[] = [];
  const host = { ...core, async getattr(...args: Parameters<typeof core.getattr>) {
    return { ...await core.getattr(...args), ...owners.get(args[0]) };
  }, async setattr(...args: Parameters<NonNullable<typeof core.setattr>>) {
    if (args[1].mode !== undefined) calls.push(`chmod:${args[1].mode}`);
    return core.setattr!(...args);
  } };
  const result = await run(["-obuilder", "-g0x10", "source", "target"], host, {
    resolveUser: name => name === "builder" ? 42 : undefined,
    async chown(path, uid, gid, context) {
      assert.equal(path, "/target");
      const entry = await resolveFusePath(context.fs, path);
      try {
        const original = await resolveFusePath(core, path);
        owners.set(original.ino, { uid: uid ?? 0, gid: gid ?? 0 });
        retained.push(original);
      }
      finally { await entry.forget(); }
      calls.push(`chown:${uid}:${gid}`);
    },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(calls, ["chown:42:16", "chmod:493"]);
  const target = await resolveFusePath(host, "/target");
  assert.equal((await host.getattr(target.ino)).uid, 42);
  assert.equal((await host.getattr(target.ino)).gid, 16);
  await target.forget();
  for (const entry of retained) await entry.forget();
});

test("strip is a trusted hook; failure removes newly installed file, retaining backup", async () => {
  const fs = await seed();
  await fs.writeFile("/target", Uint8Array.of(9));
  const result = await run(["-bs", "--strip-program=custom-strip", "source", "target"], fs.fuse!, { async strip(path, program) {
    assert.equal(program, "custom-strip"); assert.equal(path, "/target"); return 1;
  } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /strip process terminated abnormally/u);
  await assert.rejects(fs.stat("/target"), { code: "ENOENT" });
  assert.deepEqual(await fs.readFile("/target~"), Uint8Array.of(9));
});

test("missing capabilities never fabricate ownership or strip success", async () => {
  const fs = await seed();
  for (const args of [["-o1", "source", "target"], ["-s", "source", "target"]]) {
    const result = await run(args, fs.fuse!);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /Operation not supported/u);
    await assert.rejects(fs.stat("/target"), { code: "ENOENT" });
  }
  const host = { ...fs.fuse! };
  delete host.setattr;
  assert.equal((await run(["source", "target"], host)).exitCode, 1);
  await assert.rejects(fs.stat("/target"), { code: "ENOENT" });
});

test("exclusive output admission rejects a replacement race without overwriting the racer", async () => {
  const fs = await seed(), core = fs.fuse!;
  const host = { ...core, async create(...args: Parameters<NonNullable<typeof core.create>>) {
    await fs.writeFile("/target", Uint8Array.of(77));
    return fs.fuse!.create!(...args);
  } };
  assert.equal((await run(["source", "target"], host)).exitCode, 1);
  assert.deepEqual(await fs.readFile("/target"), Uint8Array.of(77));
});

test("read-only and provider failures are nonzero; cancellation escapes", async () => {
  const fs = await seed(), controller = new AbortController();
  assert.equal((await run(["source", "target"], { ...fs.fuse!, async create() { throw new FsError("EROFS"); } })).exitCode, 1);
  const host = { ...fs.fuse!, async write() { throw new FsError("ENOSPC"); } };
  assert.match((await run(["source", "target"], host)).stderr, /No space left on device/u);
  controller.abort(new Error("cancel install"));
  await assert.rejects(run(["--help"], fs.fuse!, {}, { signal: controller.signal }), /cancel install/u);
});

test("source-open failure leaves no new target; backups restore the old identity", async () => {
  for (const backup of [false, true]) {
    const fs = await seed();
    await fs.chmod!("/source", 0);
    await fs.writeFile("/target", Uint8Array.of(9));
    const original = await fs.stat("/target");
    const result = await run([backup ? "-bv" : "-v", "source", "target"], fs.fuse!);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "install: cannot open 'source' for reading: Permission denied\n");
    if (backup) {
      assert.equal(result.stdout, "'source' -> 'target' (backup: 'target~')\n'target~' -> 'target' (unbackup)\n");
      assert.equal((await fs.stat("/target")).ino, original.ino);
      assert.deepEqual(await fs.readFile("/target"), Uint8Array.of(9));
      await assert.rejects(fs.stat("/target~"), { code: "ENOENT" });
    } else {
      assert.equal(result.stdout, "removed 'target'\n'source' -> 'target'\n");
      await assert.rejects(fs.stat("/target"), { code: "ENOENT" });
    }
  }
});

test("just-created destinations reject repeated sources except numbered backup mode", async () => {
  for (const numbered of [false, true]) {
    const fs = await seed(); await fs.mkdir("/dir");
    const result = await run([...numbered ? ["--backup=numbered"] : [], "-tdir", "source", "source"], fs.fuse!);
    assert.equal(result.exitCode, numbered ? 0 : 1);
    assert.equal(result.stderr, numbered ? "" : "install: will not overwrite just-created 'dir/source' with 'source'\n");
  }
});

test("directory-only preserve-timestamps does not require an unused timestamp capability", async () => {
  const fs = await seed(), core = fs.fuse!;
  assert.equal((await run(["-dp", "dir"], { ...core, async setattr(...args: Parameters<NonNullable<typeof core.setattr>>) {
    assert.equal(args[1].atimeNs, undefined); assert.equal(args[1].mtimeNs, undefined); return fs.fuse!.setattr!(...args);
  } })).exitCode, 0);
});

test("empty or path-containing backup suffixes use GNU's fallback tilde", async () => {
  for (const suffix of ["", "a/b", "/tmp/"]) {
    const fs = await seed(); await fs.writeFile("/target", Uint8Array.of(8));
    assert.equal((await run(["-S", suffix, "source", "target"], fs.fuse!)).exitCode, 0);
    assert.deepEqual(await fs.readFile("/target~"), Uint8Array.of(8));
  }
});

test("directory overwrite and missing-parent diagnostics include GNU operands", async () => {
  const fs = await seed(); await fs.mkdir("/dir");
  assert.equal((await run(["-T", "source", "dir"], fs.fuse!)).stderr, "install: cannot overwrite directory 'dir' with non-directory 'source'\n");
  assert.equal((await run(["source", "missing/"], fs.fuse!)).stderr, "install: cannot create regular file 'missing/': No such file or directory\n");
});

test("install replaces looping destination symlinks and diagnoses non-directory destination parents", async () => {
  const fs = await seed();
  await fs.writeFile("/src", new TextEncoder().encode("payload\n"));
  await fs.writeFile("/file", new TextEncoder().encode("regular\n"));
  await fs.symlink("/dest_loop", "/dest_loop");
  const loopRes = await run(["/src", "/dest_loop"], fs.fuse!);
  assert.equal(loopRes.exitCode, 0, loopRes.stderr);
  assert.equal(new TextDecoder().decode(await fs.readFile("/dest_loop")), "payload\n");
  const nonDirRes = await run(["/src", "/file/dest"], fs.fuse!);
  assert.equal(nonDirRes.exitCode, 1);
  assert.match(nonDirRes.stderr, /cannot create regular file '\/file\/dest': Not a directory/u);
});
test("comparison tolerates unequal native read boundaries without whole reads", async () => {
  const fs = await seed();
  await run(["source", "target"], fs.fuse!);
  const before = await fs.stat("/target");
  const core = fs.fuse!;
  const target = await resolveFusePath(core, "/target");
  try {
    const host = { ...core, read(ino, fh, offset, size, options) {
      return core.read(ino, fh, offset, ino === target.ino ? Math.min(size, 1) : size, options);
    } } satisfies typeof core;
    const result = await run(["-Cv", "source", "target"], host);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal((await fs.stat("/target")).ino, before.ino);
  } finally { await target.forget(); }
});

test("install streams bounded writes through retained exclusive handles", async () => {
  const fs = await seed();
  const payload = new Uint8Array(65536 * 4 + 1).fill(42);
  await fs.writeFile("/source", payload);
  let writes = 0;
  const core = fs.fuse!;
  const host = { ...core, async write(ino, fh, offset, bytes, options) {
    assert.ok(bytes.byteLength <= 65536); writes++;
    await Promise.resolve();
    return core.write!(ino, fh, offset, bytes, options);
  } } satisfies typeof core;
  const result = await run(["source", "target"], host);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(writes >= 5);
  assert.deepEqual(await fs.readFile("/target"), payload);
});

test("install retains the admitted source through replacement before open", async () => {
  const fs = await seed(), core = fs.fuse!;
  const original = await fs.readFile("/source");
  let replaced = false;
  const host = { ...core, async open(...args: Parameters<typeof core.open>) {
    if (!replaced) {
      replaced = true;
      await fs.rename("/source", "/old-source");
      await fs.writeFile("/source", Uint8Array.of(99));
    }
    return core.open(...args);
  } };
  const result = await run(["source", "target"], host);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await fs.readFile("/target"), original);
});

test("install applies metadata to the retained output after namespace replacement", async () => {
  const fs = await seed(), core = fs.fuse!;
  let replaced = false;
  const host = { ...core, async write(...args: Parameters<NonNullable<typeof core.write>>) {
    const count = await core.write!(...args);
    if (!replaced) {
      replaced = true;
      await fs.rename("/target", "/installed");
      await fs.writeFile("/target", Uint8Array.of(99), { mode: 0o640 });
    }
    return count;
  } };
  const result = await run(["-p", "source", "target"], host);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await fs.stat("/installed")).mode & 0o777, 0o755);
  assert.equal((await fs.stat("/installed")).mtimeMs, 2000);
  assert.equal((await fs.stat("/target")).mode & 0o777, 0o640);
  assert.deepEqual(await fs.readFile("/target"), Uint8Array.of(99));
});

for (const reason of [null, false, 0, "", Number.NaN]) {
  test(`install drains acquired source handles on falsey cancellation: ${String(reason)}`, async () => {
    const fs = await seed(), core = fs.fuse!, controller = new AbortController();
    let releases = 0;
    const host = { ...core, async open(...args: Parameters<typeof core.open>) {
      const handle = await core.open(...args);
      controller.abort(reason);
      return handle;
    }, async release(...args: Parameters<typeof core.release>) {
      releases++;
      return core.release(...args);
    } };
    await assert.rejects(run(["source", "target"], host, {}, { signal: controller.signal }), error => Object.is(error, reason));
    assert.equal(releases, 1);
    await assert.rejects(fs.stat("/target"), { code: "ENOENT" });
  });
}

for (const replace of [false, true]) test(`strip sees finished bytes and applies metadata to its ${replace ? "replacement" : "original"} output`, async () => {
  const fs = await seed(), core = fs.fuse!;
  let outputHandle: unknown, flushed = false, released = false, copyFlushed = false, copyReleased = false;
  const host = { ...core,
    async create(...args: Parameters<NonNullable<typeof core.create>>) {
      const entry = await core.create!(...args); outputHandle = entry.fh; return entry;
    },
    async flush(...args: Parameters<NonNullable<typeof core.flush>>) {
      if (args[1] === outputHandle) flushed = true;
      await core.flush?.(...args);
    },
    async release(...args: Parameters<typeof core.release>) {
      if (args[1] === outputHandle) released = true;
      await core.release(...args);
    },
  };
  const stripped = Uint8Array.of(7, 8, 9);
  const result = await run(["-sp", "-m640", "source", "target"], host, { async strip(path) {
    copyFlushed = flushed; copyReleased = released;
    assert.deepEqual(await fs.readFile(path), await fs.readFile("/source"));
    if (replace) await fs.rm(path);
    await fs.writeFile(path, stripped, { mode: 0o600 });
    return 0;
  } });
  assert.equal(result.exitCode, 0, result.stderr);
  const stat = await fs.stat("/target");
  assert.equal(stat.mode & 0o7777, 0o640);
  assert.equal(stat.atimeMs, 1000);
  assert.equal(stat.mtimeMs, 2000);
  assert.deepEqual(await fs.readFile("/target"), stripped);
  assert.equal(copyFlushed, true, "copy must flush before strip");
  assert.equal(copyReleased, true, "copy handle must close before strip");
});
