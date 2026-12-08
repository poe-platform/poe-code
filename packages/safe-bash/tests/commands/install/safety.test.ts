import assert from "node:assert/strict";
import test from "node:test";
import { FsError, type CommandContext } from "../../../src/contracts/index.js";
import { renameFusePath, scopeFuseFileSystem, statFusePath, writeFuseFile, type FuseInode } from "@poe-code/safe-fs/runtime-core";
import { run, seed, wrapped } from "./helpers.js";
import { createInstallCommand } from "../../../src/commands/install/index.js";
import { Shell } from "../../../src/shell/shell.js";
import { ShellLimitError } from "../../../src/shell/types.js";

for (const maxFileBytes of [undefined, Infinity, 5]) test(`native input and compare preserve install behavior with limit ${String(maxFileBytes)}`, async () => {
  const fs = await seed();
  const host = fs.fuse!;
  const options = maxFileBytes === undefined ? {} : { maxFileBytes };
  const installed = await run(["source", "target"], host, options);
  assert.equal(installed.exitCode, 0, installed.stderr);
  assert.deepEqual(await fs.readFile("/target"), await fs.readFile("/source"));
  const before = await fs.stat("/target");
  const compared = await run(["-Cv", "source", "target"], host, options);
  assert.equal(compared.exitCode, 0, compared.stderr);
  assert.equal(compared.stdout, "");
  assert.equal((await fs.stat("/target")).ino, before.ino);
});

for (const action of ["scoped-abort", "shell-abort", "return-abort", "budget", "success"] as const) {
  test(`strip failure retains bounded removal authority: ${action}`, async () => {
    const fs = await seed();
    const before = await fs.stat("/source");
    const bytes = await fs.readFile("/source");
    const controller = new AbortController();
    const removals: string[] = [];
    const cleanups: (() => void | Promise<void>)[] = [];
    const host = wrapped(fs, {
      async create(parent, name, options) {
        const entry = await fs.fuse!.create!(parent, name, options);
        assert.ok(entry.cleanup);
        return { ...entry, cleanup: {
          async remove(options) { await entry.cleanup!.remove(options); removals.push(`/${new TextDecoder().decode(name)}`); },
          close: () => entry.cleanup!.close(),
        } };
      },
    });
    let strips = 0;
    const settings = { identity: { uid: 0, gid: 0 }, securityContext: { enabled: false },
      async strip(path: string, _program: string, context: CommandContext) {
        strips++;
        assert.deepEqual(await fs.readFile(path), bytes);
        if (action.endsWith("abort")) {
          controller.abort(false);
          if (action === "return-abort") return 0;
          throw new FsError("ENOENT");
        }
        if (action === "budget") await context.stdout.write(Uint8Array.of(120));
        return 0;
      },
    };
    const shell = action === "scoped-abort" ? undefined : new Shell({ fs: host, ...(action === "budget" ? { limits: { maxOutputBytes: bytes.length } } : {}) });
    shell?.register(createInstallCommand(settings));
    try {
      const execution = shell ? shell.exec("install -s /source /target", { signal: controller.signal })
        : run(["-s", "/source", "/target"], scopeFuseFileSystem(host, () => {}, controller.signal), settings, { signal: controller.signal, registerCleanup: cleanup => { cleanups.push(cleanup); } });
      if (action === "success") assert.equal((await execution).exitCode, 0);
      else await assert.rejects(execution, error => action === "budget" ? error instanceof ShellLimitError && error.limit === "maxOutputBytes" : Object.is(error, false));
      assert.equal(strips, 1);
      assert.deepEqual(await fs.readFile("/source"), bytes);
      const after = await fs.stat("/source");
      assert.deepEqual([after.ino, after.mode], [before.ino, before.mode]);
      if (action === "success") {
        assert.deepEqual(await fs.readFile("/target"), bytes);
        assert.equal((await fs.stat("/target")).mode & 0o7777, 0o755);
      } else await assert.rejects(fs.stat("/target"), error => error instanceof FsError && error.code === "ENOENT");
    } finally {
      await shell?.dispose();
      await Promise.allSettled(cleanups.map(cleanup => Promise.resolve().then(cleanup)));
    }
    assert.deepEqual(removals, action === "success" ? [] : ["/target"]);
  });
}

test("empty directory operand never becomes cwd or changes root permissions", async () => {
  const fs = await seed(); const before = await fs.stat("/");
  const result = await run(["-d", "-m700", ""], fs);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "install: cannot create directory '': No such file or directory\n");
  assert.equal((await fs.stat("/")).mode, before.mode);
});

test("empty source and destination operands retain their real pathname errors", async () => {
  const fs = await seed();
  assert.equal((await run(["", "target"], fs)).stderr, "install: cannot stat '': No such file or directory\n");
  for (const args of [["source", ""], ["-T", "source", ""]]) assert.equal((await run(args, fs)).stderr, "install: cannot overwrite directory '' with non-directory 'source'\n");
});

test("GNU numeric identities support leading whitespace, plus, octal and hexadecimal", async () => {
  for (const [text, value] of [[" \t7", 7], ["+7", 7], ["010", 8], ["0x10", 16], ["4294967295", undefined]] as const) {
    const fs = await seed(), calls: (number | undefined)[] = [];
    const result = await run(["-o", text, "source", "target"], fs, { chown(_path, uid) { calls.push(uid); } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(calls, value === undefined ? [] : [value]);
  }
});

for (const identity of ["-1", "4294967296", "08", "0xg", "", "1 "]) {
  test(`invalid GNU account number ${JSON.stringify(identity)}`, async () => {
    const fs = await seed();
    assert.equal((await run(["-o", identity, "source", "target"], fs)).exitCode, 1);
    await assert.rejects(fs.stat("/target"), { code: "ENOENT" });
  });
}

test("stripping may transform bytes; timestamp and mode application follow it", async () => {
  const fs = await seed();
  const result = await run(["-spm700", "--strip-program=program with spaces", "source", "target"], fs, { async strip(path, program, context) {
    assert.equal(program, "program with spaces");
    await writeFuseFile(context.fs, path, Uint8Array.of(42), { signal: context.signal });
    return 0;
  } });
  assert.equal(result.exitCode, 0);
  const metadata = await fs.stat("/target");
  assert.equal(metadata.mode & 0o7777, 0o700);
  assert.equal(metadata.atimeMs, 1000);
  assert.equal(metadata.mtimeMs, 2000);
  assert.deepEqual(await fs.readFile("/target"), Uint8Array.of(42));
});

test("a throwing strip provider removes the installation instead of reporting success", async () => {
  const fs = await seed();
  const result = await run(["-s", "source", "target"], fs, { strip() { throw new FsError("ENOENT"); } });
  assert.equal(result.exitCode, 1);
  await assert.rejects(fs.stat("/target"), { code: "ENOENT" });
});

test("strip cancellation preserves a replacement outside its acquired cleanup authority", async () => {
  const fs = await seed(), controller = new AbortController();
  const operation = run(["-s", "source", "target"], fs, { async strip() {
    await fs.rename("/target", "/original");
    await fs.writeFile("/target", Uint8Array.of(77));
    controller.abort(false);
    throw new Error("strip failed");
  } }, { signal: controller.signal });
  await assert.rejects(operation, error => error === false);
  assert.deepEqual(await fs.readFile("/target"), Uint8Array.of(77));
  assert.deepEqual(await fs.readFile("/original"), await fs.readFile("/source"));
});

test("unsupported strip cleanup is refused before replacing an existing target", async () => {
  const fs = await seed();
  await fs.writeFile("/target", Uint8Array.of(77));
  let strips = 0;
  const host = wrapped(fs, { async getattr(...args) {
    return { ...await fs.fuse!.getattr(...args), treeCleanup: false };
  } });
  const result = await run(["-s", "source", "target"], host, { strip() { strips++; return 0; } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ENOTSUP/u);
  assert.equal(strips, 0);
  assert.deepEqual(await fs.readFile("/target"), Uint8Array.of(77));
});

test("strip failure preserves a foreign write to the acquired target inode", async () => {
  const fs = await seed();
  const result = await run(["-s", "source", "target"], fs, { async strip() {
    await fs.writeFile("/target", Uint8Array.of(77));
    throw new Error("strip failed");
  } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /strip failed/u);
  assert.deepEqual(await fs.readFile("/target"), Uint8Array.of(77));
});

test("cancelled exclusive strip creation removes its unreturned owned target", async () => {
  const fs = await seed(), controller = new AbortController();
  let strips = 0;
  const host = wrapped(fs, { async create(...args) {
    assert.equal(args[2].ownCleanup, true);
    const entry = await fs.fuse!.create!(...args);
    controller.abort(false);
    return entry;
  } });
  await assert.rejects(run(["-s", "source", "target"], host, { strip() { strips++; return 0; } }, { signal: controller.signal }), error => error === false);
  assert.equal(strips, 0);
  await assert.rejects(fs.stat("/target"), { code: "ENOENT" });
  assert.deepEqual(await fs.readFile("/source"), Uint8Array.of(255, 0, 128, 65, 10));
});

test("ownership failure retains copied bytes but never pretends requested mode was applied", async () => {
  const fs = await seed();
  const result = await run(["-o42", "-m777", "source", "target"], fs, { chown() { throw new FsError("EPERM"); } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "install: cannot change ownership of 'target': Operation not permitted\n");
  assert.equal((await fs.stat("/target")).mode & 0o7777, 0o600);
  assert.deepEqual(await fs.readFile("/target"), await fs.readFile("/source"));
});

test("unknown SELinux profile and missing active profile methods are unsupported", async () => {
  for (const securityContext of [undefined, { enabled: true }]) {
    const fs = await seed();
    assert.equal((await run(["-Z", "source", "target"], fs, securityContext ? { securityContext } : {}, {}, false)).exitCode, 1);
    await assert.rejects(fs.stat("/target"), { code: "ENOENT" });
  }
});

test("active SELinux profiles get literal labels and reject preserve/set conflicts", async () => {
  const fs = await seed(), labels = new Map<string, string>();
  const securityContext = { enabled: true, apply(request: { path: string; label?: string }) { labels.set(request.path, request.label ?? "default"); } };
  assert.equal((await run(["--context=label", "source", "target"], fs, { securityContext })).exitCode, 0);
  assert.equal(labels.get("/target"), "label");
  assert.equal((await run(["--preserve-context", "-Z", "source", "other"], fs, { securityContext })).stderr, "install: cannot set target context and preserve it\n");
  await assert.rejects(fs.stat("/other"), { code: "ENOENT" });
});

test("bounded copy refusal preserves an existing target", async () => {
  const fs = await seed(); await fs.writeFile("/target", Uint8Array.of(9));
  assert.equal((await run(["source", "target"], fs, { maxFileBytes: 2 })).exitCode, 1);
  assert.deepEqual(await fs.readFile("/target"), Uint8Array.of(9));
});

test("reused native read buffers are owned before advancing", async () => {
  const fs = await seed(), buffer = Uint8Array.of(1, 2);
  const host = wrapped(fs, { async read(_ino, _handle, offset) {
    if (offset === 0n) return buffer;
    if (offset === 2n) { buffer.set([3, 4]); return buffer; }
    buffer.fill(99); return new Uint8Array();
  } });
  assert.equal((await run(["source", "target"], host)).exitCode, 0);
  assert.deepEqual(await fs.readFile("/target"), Uint8Array.of(1, 2, 3, 4));
});

test("input cleanup is registered before acquisition and finalized after output refusal", async () => {
  const fs = await seed(); let registered = false, closed = 0;
  const host = wrapped(fs, {
    async open(...args) { assert.ok(registered); return fs.fuse!.open(...args); },
    async release(...args) { closed++; await fs.fuse!.release(...args); },
    async create() { throw new FsError("ENOSPC"); },
  });
  assert.equal((await run(["source", "target"], host, {}, { registerCleanup() { registered = true; } })).exitCode, 1);
  assert.equal(closed, 1);
});

test("numbered backup does not remove a replacement inserted after exclusive rename", async () => {
  const fs = await seed(); await fs.writeFile("/target", Uint8Array.of(8));
  const host = wrapped(fs, { async rename(...args) {
    assert.equal(args[4]?.noReplace, true);
    await fs.fuse!.rename!(...args);
    await fs.writeFile("/target", Uint8Array.of(77));
  } });
  assert.equal((await run(["--backup=numbered", "source", "target"], host)).exitCode, 1);
  assert.deepEqual(await fs.readFile("/target"), Uint8Array.of(77));
  assert.deepEqual(await fs.readFile("/target.~1~"), Uint8Array.of(8));
});

test("new directories use requested creation permissions and skip redundant chmod", async () => {
  const fs = await seed(), creations: number[] = [];
  const host = wrapped(fs, {
    async mkdir(parent, name, mode, options) { creations.push(mode); return fs.fuse!.mkdir!(parent, name, mode, options); },
    async setattr() { throw new FsError("EPERM"); },
  });
  assert.equal((await run(["-dm700", "new"], host)).exitCode, 0);
  assert.deepEqual(creations, [0o700]);
  assert.equal((await fs.stat("/new")).mode & 0o7777, 0o700);
});

test("directory ownership uses restrictive creation and avoids redundant ownership calls", async () => {
  const fs = await seed(); let createdMode = 0;
  const host = wrapped(fs, { async mkdir(parent, name, mode, options) { createdMode = mode; return fs.fuse!.mkdir!(parent, name, mode, options); } });
  assert.equal((await run(["-dm777", "-o0", "new"], host, { chown() { throw new Error("unchanged owner must not be reassigned"); } })).exitCode, 0);
  assert.equal(createdMode, 0o700);
  assert.equal((await fs.stat("/new")).mode & 0o7777, 0o777);
});

test("compare includes caller group rather than accepting identical bytes alone", async () => {
  const fs = await seed(); await run(["source", "target"], fs);
  const before = await fs.stat("/target");
  assert.equal((await run(["-Cv", "source", "target"], fs, { identity: { uid: 0, gid: 20 } })).stdout, "removed 'target'\n'source' -> 'target'\n");
  assert.notEqual((await fs.stat("/target")).ino, before.ino);
});

test("cleanup closure before stream admission cannot publish an empty successful copy", async () => {
  const fs = await seed(); let opened = 0;
  const host = wrapped(fs, { async open(...args) { opened++; return fs.fuse!.open(...args); } });
  const result = await run(["source", "target"], host, {}, { registerCleanup(close) { void close(); } });
  assert.equal(result.exitCode, 1);
  assert.equal(opened, 0);
  await assert.rejects(fs.stat("/target"), { code: "ENOENT" });
});

test("a backend silently dropping requested regular-file mode bits cannot report success", async () => {
  const fs = await seed();
  const host = wrapped(fs, { async setattr(ino, attributes, handle, options) { return fs.fuse!.setattr!(ino, { ...attributes, ...(attributes.mode === undefined ? {} : { mode: attributes.mode & ~0o2000 }) }, handle, options); } });
  const result = await run(["-m2700", "source", "target"], host);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /Operation not supported.*did not retain requested mode/u);
  assert.equal((await fs.stat("/target")).mode & 0o7777, 0o700);
});

test("explicit exclusive-rename capability preserves numbered symlink backup identity", async () => {
  const fs = await seed(); await fs.symlink!("source", "/target");
  const original = await fs.lstat("/target");
  const result = await run(["--backup=numbered", "source", "target"], fs, { async renameExclusive(source, destination, context) {
    await assert.rejects(statFusePath(context.fs, destination, { followFinal: false }), { code: "ENOENT" });
    await renameFusePath(context.fs, source, destination, { signal: context.signal, noReplace: true });
  } });
  assert.equal(result.exitCode, 0);
  assert.equal((await fs.lstat("/target.~1~")).ino, original.ino);
  assert.equal(await fs.readlink!("/target.~1~"), "source");
  assert.deepEqual(await fs.readFile("/target"), Uint8Array.of(255, 0, 128, 65, 10));
});

test("numbered symlink backup without exclusive movement fails without consuming the link", async () => {
  const fs = await seed(); await fs.symlink!("source", "/target");
  const host = wrapped(fs, { async rename() { throw new FsError("ENOTSUP"); } });
  const result = await run(["--backup=numbered", "source", "target"], host);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /Operation not supported/u);
  assert.equal(await fs.readlink!("/target"), "source");
});

test("numbered backup selection handles gaps and ignores malformed backup names", async () => {
  const fs = await seed();
  for (const name of ["target", "target.~2~", "target.~11~", "target.~x~", "target.~99"]) await fs.writeFile(`/${name}`, Uint8Array.of(9));
  assert.equal((await run(["--backup=existing", "source", "target"], fs)).exitCode, 0);
  assert.deepEqual(await fs.readFile("/target.~12~"), Uint8Array.of(9));
});

test("backing up onto the actual source entry is rejected with the source operand", async () => {
  const fs = await seed(); await fs.writeFile("/target", Uint8Array.of(9)); await fs.writeFile("/target~", Uint8Array.of(7));
  const result = await run(["-b", "target~", "target"], fs);
  assert.equal(result.stderr, "install: backing up 'target' might destroy source;  'target~' not copied\n");
  assert.deepEqual(await fs.readFile("/target"), Uint8Array.of(9));
  assert.deepEqual(await fs.readFile("/target~"), Uint8Array.of(7));
});

test("a distinct hardlink backup name may be replaced without destroying the source", async () => {
  const fs = await seed(); await fs.writeFile("/target", Uint8Array.of(9)); await fs.link!("/source", "/target~");
  const source = await fs.stat("/source"), previous = await fs.stat("/target");
  const result = await run(["-b", "source", "target"], fs);
  assert.equal(result.exitCode, 0);
  assert.equal((await fs.stat("/source")).ino, source.ino);
  assert.equal((await fs.stat("/target~")).ino, previous.ino);
  assert.deepEqual(await fs.readFile("/target~"), Uint8Array.of(9));
  assert.deepEqual(await fs.readFile("/source"), Uint8Array.of(255, 0, 128, 65, 10));
  assert.deepEqual(await fs.readFile("/target"), await fs.readFile("/source"));
});

test("cleanup-only failure is reported before final metadata is applied", async () => {
  const fs = await seed(); let source: FuseInode | undefined;
  const host = wrapped(fs, {
    async open(ino, options) { source = ino; return fs.fuse!.open(ino, options); },
    async release(ino, handle) { await fs.fuse!.release(ino, handle); if (ino === source) throw new Error("source cleanup failed"); },
  });
  const result = await run(["source", "target"], host);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "install: source cleanup failed\n");
  assert.equal((await fs.stat("/target")).mode & 0o7777, 0o600);
});

test("cancellation during cleanup outranks a simultaneous cleanup failure", async () => {
  const fs = await seed(), controller = new AbortController();
  const host = wrapped(fs, { async release(...args) {
    await fs.fuse!.release(...args);
    controller.abort(false); throw new Error("secondary cleanup error");
  } });
  await assert.rejects(run(["source", "target"], host, {}, { signal: controller.signal }), error => error === false);
});

for (const strip of [false, true]) {
  test(`preserved timestamps use the opened source snapshot unless stripping; strip=${strip}`, async () => {
    const fs = await seed(); let opened = 0, closed = 0, source: FuseInode | undefined;
    const bytes = await fs.readFile("/source");
    await fs.utimes!("/source", 1000, 2000);
    const host = wrapped(fs, {
      async open(ino, options) {
        if (options?.access === "read") { source = ino; opened++; }
        return fs.fuse!.open(ino, options);
      },
      async getattr(ino, handle, options) {
        const attr = await fs.fuse!.getattr(ino, handle, options);
        return ino === source && handle ? { ...attr, atimeNs: 9000000000n, mtimeNs: 8000000000n } : attr;
      },
      async release(ino, handle) { if (ino === source) closed++; await fs.fuse!.release(ino, handle); },
    });
    const result = await run([strip ? "-sp" : "-p", "source", "target"], host, { strip: () => 0 });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(opened, 1);
    assert.equal(closed, 1);
    const target = await fs.stat("/target");
    assert.equal(target.atimeMs, strip ? 1000 : 9000);
    assert.equal(target.mtimeMs, strip ? 2000 : 8000);
    assert.deepEqual(await fs.readFile("/target"), bytes);
  });
}

test("source access during copying does not replace the pre-read preserved timestamp snapshot", async () => {
  const fs = await seed(), snapshot = await fs.stat("/source"), bytes = Uint8Array.of(255, 0, 128, 65, 10);
  const events: string[] = [];
  let source: FuseInode | undefined;
  const host = wrapped(fs, {
    async open(ino, options) { source = ino; return fs.fuse!.open(ino, options); },
    async getattr(ino, handle, options) { if (ino === source && handle) events.push("fstat"); return fs.fuse!.getattr(ino, handle, options); },
    async read(ino, handle, offset, size, options) {
      events.push("read");
      const result = await fs.fuse!.read(ino, handle, offset, size, options);
      await fs.utimes!("/source", 9000, snapshot.mtimeMs);
      return result;
    },
    async release(ino, handle) { if (ino === source) events.push("close"); await fs.fuse!.release(ino, handle); },
  });
  assert.deepEqual(await run(["-p", "source", "target"], host), { exitCode: 0, stdout: "", stderr: "" });
  const sourceAfter = await fs.stat("/source"), targetBeforeRead = await fs.stat("/target");
  assert.equal(sourceAfter.atimeMs, 9000);
  assert.equal(sourceAfter.mtimeMs, snapshot.mtimeMs);
  assert.equal(targetBeforeRead.atimeMs, snapshot.atimeMs);
  assert.equal(targetBeforeRead.mtimeMs, snapshot.mtimeMs);
  assert.deepEqual(events, ["fstat", "read", "read", "close"]);
  assert.deepEqual(await fs.readFile("/target"), bytes);
});

test("retained source authority survives pathname substitution before open", async () => {
  const fs = await seed(), bytes = await fs.readFile("/source"); let closed = 0;
  const host = wrapped(fs, {
    async open(ino, options) {
      await fs.rename("/source", "/original");
      await fs.writeFile("/source", Uint8Array.of(99));
      return fs.fuse!.open(ino, options);
    },
    async release(...args) { closed++; await fs.fuse!.release(...args); },
  });
  assert.equal((await run(["source", "target"], host)).exitCode, 0);
  assert.equal(closed, 2);
  assert.deepEqual(await fs.readFile("/target"), bytes);
  assert.deepEqual(await fs.readFile("/source"), Uint8Array.of(99));
});

test("native cancellation settles a cooperative read before releasing its handle", async () => {
  const fs = await seed(), controller = new AbortController();
  let entered!: () => void, closed = 0, active = false;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const host = wrapped(fs, {
    async read(_ino, _handle, _offset, _size, options) {
      active = true;
      try { return await new Promise<Uint8Array>((_resolve, reject) => {
        options!.signal!.addEventListener("abort", () => reject(options!.signal!.reason), { once: true });
        entered();
      }); } finally { active = false; }
    },
    async release(...args) { assert.equal(active, false); closed++; await fs.fuse!.release(...args); },
  });
  const command = run(["source", "target"], host, {}, { signal: controller.signal });
  const checked = assert.rejects(command, error => error === false);
  await ready;
  controller.abort(false);
  await checked;
  assert.equal(closed, 1);
});

test("trusted mode setter receives file versus new/existing directory operation kinds", async () => {
  const fs = await seed(); await fs.mkdir("/existing", { mode: 0o755 });
  const calls: { path: string; mode: number; kind: string }[] = [];
  const host = wrapped(fs, { async setattr() { throw new Error("trusted setMode must own mode changes"); }, async mkdir(parent, name, mode, options) {
    return fs.fuse!.mkdir!(parent, name, new TextDecoder().decode(name) === "new" ? mode & ~0o200 : mode, options);
  } });
  const options = { async setMode(request: { path: string; mode: number; kind: string }) {
    calls.push(request); await fs.chmod!(request.path, request.mode);
  } };
  assert.equal((await run(["-m700", "source", "target"], host, options)).exitCode, 0);
  assert.equal((await run(["-dm600", "new", "existing"], host, options)).exitCode, 0);
  assert.equal((await run(["-Dm700", "source", "parent/file"], host, options)).exitCode, 0);
  assert.deepEqual(calls, [
    { path: "/target", mode: 0o700, kind: "file" },
    { path: "/new", mode: 0o600, kind: "new-directory" },
    { path: "/existing", mode: 0o600, kind: "existing-directory" },
    { path: "/parent/file", mode: 0o700, kind: "file" },
  ]);
});

test("strict trusted setter preserves native failure bytes and pre-chmod modes", async () => {
  for (const directory of [false, true]) {
    const fs = await seed();
    const host = wrapped(fs, { async mkdir(parent, name, mode, options) { return fs.fuse!.mkdir!(parent, name, mode & ~0o6000, options); } });
    const result = await run(directory ? ["-dm", "a+s", "target"] : ["-m2700", "source", "target"], host, {
      setMode(request) { assert.equal(request.kind, directory ? "new-directory" : "file"); throw new FsError("EPERM"); },
    });
    assert.deepEqual(result, { exitCode: 1, stdout: "", stderr: "install: cannot change permissions of 'target': Operation not permitted\n" });
    assert.equal((await fs.stat("/target")).mode & 0o7777, directory ? 0 : 0o600);
    if (!directory) assert.deepEqual(await fs.readFile("/target"), Uint8Array.of(255, 0, 128, 65, 10));
  }
});
