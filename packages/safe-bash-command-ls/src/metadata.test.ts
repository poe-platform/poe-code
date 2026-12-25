import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, createMountFuseFileSystem, mkdirFusePath, writeFuseFile, symlinkFusePath, setattrFusePath, resolveFusePath, removeFusePath, statFusePath, readFuseFile, readlinkFusePath } from "@poe-code/safe-fs";
import { rootFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type FuseFileSystem, type FuseInode } from "safe-bash-contracts";
import { createLsCommand, type LsCommandsOptions } from "./index.js";

async function run(fs: FuseFileSystem, args: string[], configuration: LsCommandsOptions = {}, signal = new AbortController().signal) {
  let stdout = "", stderr = "";
  const result = await createLsCommand(configuration).execute({
    command: "ls", args, fs, cwd: "/", env: { TZ: "UTC", LC_ALL: "C" }, stdin: toByteSource(""), signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

function tracked(backing: FuseFileSystem) {
  const references = new Map<FuseInode, number>();
  const names: string[] = [];
  let handles = 0;
  const fs: FuseFileSystem = {
    ...backing,
    async lookup(...args) {
      names.push(new TextDecoder().decode(args[1]));
      const entry = await backing.lookup(...args);
      references.set(entry.ino, (references.get(entry.ino) ?? 0) + 1);
      return entry;
    },
    async forget(ino, count) {
      references.set(ino, (references.get(ino) ?? 0) - count);
      await backing.forget(ino, count);
    },
    async opendir(...args) { const handle = await backing.opendir(...args); handles++; return handle; },
    async releasedir(...args) { handles--; await backing.releasedir(...args); },
  };
  delete fs.statChild;
  delete fs.readdirChild;
  return { fs, names, checkCleanup() {
    assert.equal(handles, 0, "directory handles released");
    assert.ok([...references.values()].every(count => count === 0), "every lookup reference released exactly once");
  } };
}

for (const depth of [1, 2, 5]) test(`ls -la over 280 files walks ancestors once at depth ${depth}`, async () => {
  const backing = createMemoryFuseFileSystem();
  const path = "/" + Array.from({ length: depth }, (_, i) => `dir${i}`).join("/");
  await mkdirFusePath(backing, path, { recursive: true });
  const names = Array.from({ length: 280 }, (_, i) => `file${String(i).padStart(3, "0")}`);
  for (const name of names) await writeFuseFile(backing, `${path}/${name}`, new Uint8Array());
  const host = tracked(backing);
  const result = await run(host.fs, ["-la", "--time-style=+fixed", path]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.split("\n").length, 284);
  assert.equal(result.stdout.split("\n").slice(3).join("\n"), names.map(name => `-rw-rw-rw- 1 0 0 0 fixed ${name}\n`).join(""));
  host.checkCleanup();
  const ancestorLookups = host.names.filter(name => name.startsWith("dir")).length;
  assert.equal(ancestorLookups, 6 * depth - 1);
});

test("ls -la batches child metadata through statChildren", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/dir/sub", { recursive: true });
  const names = Array.from({ length: 2500 }, (_, i) => `file${String(i).padStart(4, "0")}`);
  for (const name of names) await writeFuseFile(backing, `/dir/${name}`, new Uint8Array(1));
  await symlinkFusePath(backing, "file000", "/dir/link");
  const expected = await run(tracked(backing).fs, ["-la", "--time-style=+fixed", "/dir"]);
  const host = tracked(backing);
  const batches: number[] = [];
  host.fs.statChildren = async (parent, children) => {
    batches.push(children.length);
    return Promise.all(children.map(async child => {
      const entry = await backing.lookup(parent, child);
      await backing.forget(entry.ino, 1);
      return entry.attr;
    }));
  };
  const result = await run(host.fs, ["-la", "--time-style=+fixed", "/dir"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, expected.stdout);
  assert.deepEqual(batches, [1000, 1000, 502]);
  assert.equal(host.names.filter(name => name.startsWith("file")).length, 0);
  host.checkCleanup();
});

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/home/user/sub", { recursive: true });
  for (const [name, size, time, mode] of [[".hidden", 1, 30, 0o600], ["a", 2, 20, 0o644], ["b", 3, 10, 0o755]] as const) {
    await writeFuseFile(fs, `/home/user/${name}`, new Uint8Array(size));
    await setattrFusePath(fs, `/home/user/${name}`, { mode, mtimeNs: BigInt(time) });
  }
  await setattrFusePath(fs, "/home/user/sub", { mtimeNs: 0n });
  return fs;
}

for (const [args, names] of [
  [["-l", "--time-style=+fixed"], ["a", "b", "sub"]],
  [["-i"], ["a", "b", "sub"]],
  [["-t"], ["a", "b", "sub"]],
  [["-S"], ["b", "a", "sub"]],
  [["-F"], ["a", "b*", "sub/"]],
  [["-aF"], ["./", "../", ".hidden", "a", "b*", "sub/"]],
  [["-Al", "--time-style=+fixed"], [".hidden", "a", "b", "sub"]],
] as const) test(`metadata listing preserves ${args.join(" ")}`, async () => {
  const backing = await fixture(), host = tracked(backing);
  const result = await run(host.fs, [...args, "home/user"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const lines = result.stdout.trimEnd().split("\n");
  if (args.some(arg => arg === "--time-style=+fixed")) lines.shift();
  assert.deepEqual(lines.map(line => line.split(" ").at(-1)), names);
  if (args[0] === "-i") {
    for (const line of lines) {
      const name = line.split(" ").at(-1)!;
      assert.equal(line, `${(await statFusePath(backing, `/home/user/${name}`)).ino} ${name}`);
    }
  }
  host.checkCleanup();
  assert.ok(host.names.filter(name => name === "home").length <= 6);
});

test("long listings retain relative, absolute, parent and dangling link semantics", async () => {
  const backing = await fixture();
  for (const [target, name] of [["a", "relative"], ["/home/user/b", "absolute"], ["../user/a", "parent"], ["absent", "dangling"]]) {
    await symlinkFusePath(backing, target!, `/home/user/${name}`);
  }
  const host = tracked(backing);
  const literal = await run(host.fs, ["-l", "--time-style=+fixed", "/home/user"]);
  assert.equal(literal.exitCode, 0, literal.stderr);
  for (const spelling of ["relative -> a", "absolute -> /home/user/b", "parent -> ../user/a", "dangling -> absent"]) assert.ok(literal.stdout.includes(spelling + "\n"));
  const dangling = await run(host.fs, ["-lL", "--time-style=+fixed", "/home/user"]);
  assert.equal(dangling.exitCode, 1);
  assert.ok(dangling.stdout.includes("l????????? ? ? ? ? ? dangling\n"));
  assert.ok(dangling.stdout.includes("-rw-r--r-- 1 0 0 2 fixed a\n"));
  assert.ok(dangling.stdout.includes("-rw-r--r-- 1 0 0 2 fixed relative\n"));
  assert.ok(dangling.stderr.includes("ENOENT"));
  assert.ok(dangling.stderr.includes("/home/user/dangling"));
  await removeFusePath(host.fs, "/home/user/dangling");
  const followed = await run(host.fs, ["-lL", "--time-style=+fixed", "/home/user"]);
  assert.equal(followed.exitCode, 0, followed.stderr);
  assert.ok(followed.stdout.includes("-rw-r--r-- 1 0 0 2 fixed relative\n"));
  assert.ok(followed.stdout.includes("-rw-r--r-- 1 0 0 2 fixed parent\n"));
  assert.ok(followed.stdout.includes("-rwxr-xr-x 1 0 0 3 fixed absolute\n"));
  host.checkCleanup();
});

test("-L checks the live child type when a directory entry becomes a symlink", async () => {
  const backing = await fixture(), host = tracked(backing);
  const readdir = host.fs.readdir;
  host.fs.readdir = async (...args) => {
    const page = await readdir(...args);
    await removeFusePath(backing, "/home/user/a");
    await symlinkFusePath(backing, "/home/user/b", "/home/user/a");
    return page;
  };
  const result = await run(host.fs, ["-lL", "--time-style=+fixed", "/home/user"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.includes("-rwxr-xr-x 1 0 0 3 fixed a\n"));
  host.checkCleanup();
});

for (const view of ["root", "mounted", "rooted"] as const) test(`metadata traversal preserves ${view} boundaries and recursive headings`, async () => {
  const backing = await fixture();
  await writeFuseFile(backing, "/home/user/sub/leaf", new Uint8Array());
  await symlinkFusePath(backing, "/home/user/a", "/home/user/sub/absolute");
  await symlinkFusePath(backing, "../a", "/home/user/sub/parent");
  const retained = view === "rooted" ? await resolveFusePath(backing, "/home/user") : undefined;
  const fs = view === "mounted" ? createMountFuseFileSystem([
    { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
    { path: "/mount", core: backing, readOnly: false },
  ]) : retained ? rootFuseFileSystem(backing, retained) : backing;
  const host = tracked(fs), path = view === "mounted" ? "/mount/home/user" : retained ? "/" : "/home/user";
  try {
    const result = await run(host.fs, ["-lRL", "--time-style=+fixed", path]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.stdout.startsWith(`${path}:\n`));
    assert.ok(result.stdout.includes(`${path === "/" ? "" : path}/sub:\n`));
    assert.ok(result.stdout.includes("-rw-r--r-- 1 0 0 2 fixed absolute\n"));
    assert.ok(result.stdout.includes("-rw-r--r-- 1 0 0 2 fixed parent\n"));
    const dots = await run(host.fs, ["-ai", retained ? "/" : view === "mounted" ? "/mount" : "/"]);
    assert.equal(dots.exitCode, 0, dots.stderr);
    assert.ok(dots.stdout.includes(" .\n"));
    assert.ok(dots.stdout.includes(" ..\n"));
    host.checkCleanup();
  } finally { await retained?.forget(); }
});

for (const code of ["ENOENT", "EACCES", "EAGAIN", "EIO"] as const) test(`per-entry ${code} preserves full path diagnostics and releases the retained parent`, async () => {
  const host = tracked(await fixture());
  const lookup = host.fs.lookup;
  host.fs.lookup = async (...args) => {
    if (new TextDecoder().decode(args[1]) === "b") throw new FsError(code, { syscall: "lookup", message: "entry unavailable" });
    return lookup(...args);
  };
  const result = await run(host.fs, ["-l", "--time-style=+fixed", "/home/user"]);
  assert.deepEqual(result, { exitCode: 1, stdout: "total ?\n-rw-r--r-- 1 0 0 2 fixed a\n-????????? ? ? ? ? ? b\ndrwxrwxrwx 2 0 0 0 fixed sub\n", stderr: `ls: ${code}: entry unavailable, lookup '/home/user/b'\n` });
  host.checkCleanup();
});

test("each child lookup checks current directory search permission", async () => {
  const backing = await fixture(), host = tracked(backing);
  const lookup = host.fs.lookup;
  host.fs.lookup = async (...args) => {
    const entry = await lookup(...args);
    if (new TextDecoder().decode(args[1]) === "a") await backing.setattr!(args[0], { mode: 0o600 });
    return entry;
  };
  const result = await run(host.fs, ["-l", "/home/user"]);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stdout.includes(" a\n"));
  assert.ok(result.stdout.includes("-????????? ? ? ? ? ? b\n"));
  assert.ok(result.stdout.includes("d????????? ? ? ? ? ? sub\n"));
  assert.ok(result.stderr.includes("EACCES"));
  host.checkCleanup();
});

for (const reason of [null, false, new Error("cancel listing")]) test(`abort during child metadata releases all references: ${String(reason)}`, async () => {
  const host = tracked(await fixture()), controller = new AbortController();
  const lookup = host.fs.lookup;
  host.fs.lookup = async (...args) => {
    const entry = await lookup(...args);
    if (new TextDecoder().decode(args[1]) === "a") controller.abort(reason);
    return entry;
  };
  await assert.rejects(run(host.fs, ["-l", "/home/user"], {}, controller.signal), error => error === reason);
  host.checkCleanup();
});

test("cleanup failures do not replace the primary provider failure", async () => {
  const host = tracked(await fixture());
  const lookup = host.fs.lookup, forget = host.fs.forget;
  let failedParent: FuseInode | undefined;
  host.fs.lookup = async (...args) => {
    if (new TextDecoder().decode(args[1]) === "b") { failedParent = args[0]; throw new FsError("EAGAIN"); }
    return lookup(...args);
  };
  host.fs.forget = async (...args) => { await forget(...args); if (args[0] === failedParent) throw new FsError("EIO"); };
  const result = await run(host.fs, ["-l", "/home/user"]);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("EAGAIN"));
  assert.ok(!result.stderr.includes("EIO"));
  host.checkCleanup();
});

for (const limits of [{ maxDirectoryEntries: 2 }, { maxRecursiveDirectoryDepth: 0 }]) test(`metadata listings preserve limits ${JSON.stringify(limits)}`, async () => {
  const host = tracked(await fixture());
  const result = await run(host.fs, ["-lR", "/home/user"], { limits });
  assert.equal(result.exitCode, "maxDirectoryEntries" in limits ? 2 : 1);
  assert.ok(result.stderr.includes("maxDirectoryEntries" in limits ? "EFBIG" : "directory depth limit"), result.stderr);
  host.checkCleanup();
});

test("parent-relative inspection preserves full-path budgets", async () => {
  const backing = await fixture(), host = tracked(backing);
  const fs = { ...host.fs, pathLimits: { maxPathComponents: 2 } };
  const result = await run(fs, ["-l", "/home/user"]);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("ENAMETOOLONG"));
  assert.ok(result.stderr.includes("/home/user/a"));
  host.checkCleanup();
});

test("optional statChild observes every entry without repeated ancestor walks", async () => {
  const backing = createMemoryFuseFileSystem(), path = "/one/two/three/four/five";
  await mkdirFusePath(backing, path, { recursive: true });
  for (let i = 0; i < 280; i++) await writeFuseFile(backing, `${path}/file${i}`, new Uint8Array());
  const host = tracked(backing), observed: string[] = [];
  host.fs.statChild = async (parent, name, options) => {
    observed.push(new TextDecoder().decode(name));
    const entry = await backing.lookup(parent, name, options);
    try { return entry.attr; }
    finally { await backing.forget(entry.ino, 1); }
  };
  const result = await run(host.fs, ["-la", "--time-style=+fixed", path]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.split("\n").length, 284);
  assert.equal(observed.filter(name => name.startsWith("file")).length, 280);
  assert.ok(host.names.length <= 30);
  host.checkCleanup();
});

test("entry disappearance after enumeration reports the child path", async () => {
  const backing = await fixture(), host = tracked(backing), readdir = host.fs.readdir;
  host.fs.readdir = async (...args) => {
    const page = await readdir(...args);
    await removeFusePath(backing, "/home/user/b");
    return page;
  };
  const result = await run(host.fs, ["-l", "/home/user"]);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stdout.includes(" a\n"));
  assert.ok(result.stdout.includes("-????????? ? ? ? ? ? b\n"));
  assert.ok(result.stdout.includes(" sub\n"));
  assert.ok(result.stderr.includes("ENOENT"));
  assert.ok(result.stderr.includes("/home/user/b"));
  host.checkCleanup();
});

for (const method of ["opendir", "readdir", "releasedir"] as const) test(`directory ${method} failure preserves cleanup`, async () => {
  const host = tracked(await fixture());
  if (method === "releasedir") {
    const release = host.fs.releasedir;
    host.fs.releasedir = async (...args) => { await release(...args); throw new FsError("EIO"); };
  } else host.fs[method] = async () => { throw new FsError("EIO"); };
  const result = await run(host.fs, ["-l", "/home/user"]);
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("EIO"));
  host.checkCleanup();
});

test("provider-owned diagnostic paths remain unchanged", async () => {
  const host = tracked(await fixture()), lookup = host.fs.lookup;
  host.fs.lookup = async (...args) => {
    if (new TextDecoder().decode(args[1]) === "a") throw new FsError("EAGAIN", { path: "a", message: "revision changed" });
    return lookup(...args);
  };
  const result = await run(host.fs, ["-l", "/home/user"]);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stdout.includes("-????????? ? ? ? ? ? a\n"));
  assert.ok(result.stdout.includes(" b\n"));
  assert.equal(result.stderr, "ls: EAGAIN: revision changed 'a'\n");
  host.checkCleanup();
});

for (const target of ["../../../outside", "/outside"]) test(`-L retains mounted symlink confinement for ${target}`, async () => {
  const backing = await fixture(), outer = createMemoryFuseFileSystem();
  await writeFuseFile(outer, "/outside", new Uint8Array([1]));
  await symlinkFusePath(backing, target, "/home/user/escape");
  const host = tracked(createMountFuseFileSystem([
    { path: "/", core: outer, readOnly: false },
    { path: "/mount", core: backing, readOnly: false },
  ]));
  const expected = await statFusePath(host.fs, "/mount/home/user/escape").then(() => undefined, error => error as Error);
  assert.ok(expected instanceof FsError);
  const result = await run(host.fs, ["-lL", "/mount/home/user"]);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stdout.includes("l????????? ? ? ? ? ? escape\n"));
  assert.ok(result.stdout.includes(" a\n"));
  assert.equal(result.stderr, `ls: ${expected.message}\n`);
  host.checkCleanup();
});

test("symlinked directory operands retain expanded path budgets", async () => {
  const backing = await fixture();
  await symlinkFusePath(backing, "/home/user", "/link");
  const host = tracked(backing);
  const fs = { ...host.fs, pathLimits: { maxPathBytes: 16 } };
  const result = await run(fs, ["-lL", "/link"]);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("ENAMETOOLONG"), result.stderr);
  host.checkCleanup();
});

// GNU coreutils 9.4: a failed -L stat retains the name and dirent type,
// unknown metadata uses ?, and size/time sorting treats it as zero.
for (const [flags, expected] of [
  ["-SL", "z\na\ndangling\n"],
  ["-tL", "z\na\ndangling\n"],
  ["-FL", "a\ndangling@\nz\n"],
] as const) test(`failed child metadata preserves ${flags} output`, async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/dir");
  for (const [name, size] of [["a", 2], ["z", 4]] as const) {
    await writeFuseFile(backing, `/dir/${name}`, new Uint8Array(size));
    await setattrFusePath(backing, `/dir/${name}`, { mtimeNs: BigInt(size) });
  }
  await symlinkFusePath(backing, "absent", "/dir/dangling");
  const host = tracked(backing);
  const result = await run(host.fs, [flags, "/dir"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, expected);
  assert.ok(result.stderr.includes("/dir/dangling"));
  host.checkCleanup();
});

test("failed batched child metadata retains readable rows and unknown inode", async () => {
  const backing = await fixture(), host = tracked(backing);
  const lookup = host.fs.lookup;
  host.fs.lookup = async (...args) => {
    if (new TextDecoder().decode(args[1]) === "b") throw new FsError("EACCES");
    return lookup(...args);
  };
  host.fs.statChildren = async (parent, names) => Promise.all(names.map(async name => {
    if (new TextDecoder().decode(name) === "b") return new FsError("EACCES");
    const entry = await backing.lookup(parent, name);
    await backing.forget(entry.ino, 1);
    return entry.attr;
  }));
  const result = await run(host.fs, ["-i", "/home/user"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, `${(await statFusePath(backing, "/home/user/a")).ino} a\n? b\n${(await statFusePath(backing, "/home/user/sub")).ino} sub\n`);
  assert.ok(result.stderr.includes("/home/user/b"));
  host.checkCleanup();
});

test("recursive listing continues siblings after an unreadable directory", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/dir/a", { recursive: true });
  await mkdirFusePath(backing, "/dir/b");
  await writeFuseFile(backing, "/dir/b/leaf", new Uint8Array());
  const unreadable = (await statFusePath(backing, "/dir/a")).ino;
  const host = tracked(backing), opendir = host.fs.opendir;
  host.fs.opendir = async (...args) => {
    if ((await backing.getattr(args[0])).ino === unreadable) throw new FsError("EACCES");
    return opendir(...args);
  };
  const result = await run(host.fs, ["-R", "/dir"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "/dir:\na\nb\n\n/dir/a:\n\n/dir/b:\nleaf\n");
  assert.ok(result.stderr.includes("EACCES"));
  host.checkCleanup();
});

for (const flags of ["-lR", "-laR", "-lRr", "-lRS"]) test(`recursive metadata scans preserve ${flags} output without visiting descendants`, async context => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/dir/sub", { recursive: true });
  await writeFuseFile(backing, "/dir/sub/file", new Uint8Array(17));
  await writeFuseFile(backing, "/dir/.hidden", new Uint8Array(2));
  const expected = await run(backing, [flags, "/dir"]);
  const rows = await Promise.all(["sub", "sub/file", ".hidden"].map(async path => ({
    path: new TextEncoder().encode(path), attr: await statFusePath(backing, `/dir/${path}`),
    type: path === "sub" ? "directory" : "file",
  })));
  const scan = context.mock.fn(async () => rows);
  Reflect.set(backing, "scanTree", scan);
  const trackedFs = tracked(backing);
  assert.deepEqual(await run(trackedFs.fs, [flags, "/dir"]), expected);
  assert.equal(scan.mock.callCount(), 1);
  if (flags !== "-laR") assert.ok(!trackedFs.names.includes("sub") && !trackedFs.names.includes("file"));
  trackedFs.checkCleanup();
});

test("recursive scans resume at mount boundaries and leave unsorted traversal alone", async context => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/dir/sub", { recursive: true });
  await writeFuseFile(backing, "/dir/sub/file", new Uint8Array(3));
  const expected = await run(backing, ["-lR", "/dir"]);
  const scan = context.mock.fn(async () => {
    if (scan.mock.callCount() > 0) throw new FsError("ENOTSUP");
    return [{ path: new TextEncoder().encode("sub"), type: "directory", fallback: true }];
  });
  Reflect.set(backing, "scanTree", scan);
  const trackedFs = tracked(backing);
  assert.deepEqual(await run(trackedFs.fs, ["-lR", "/dir"]), expected);
  assert.equal(scan.mock.callCount(), 2);
  assert.ok(trackedFs.names.includes("file"));
  const before = scan.mock.callCount();
  assert.equal((await run(trackedFs.fs, ["-lRU", "/dir"])).exitCode, 0);
  assert.equal(scan.mock.callCount(), before);
  trackedFs.checkCleanup();
});

test("classify abbreviations inspect executable modes only while classification is selected", async () => {
  for (const args of [["--classi"], ["--classi", "-p"], ["--classi", "--indicator-style=none"]]) {
    const host = tracked(await fixture());
    const result = await run(host.fs, [...args, "/home/user"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(host.names.includes("b"), args.length === 1, args.join(" "));
    host.checkCleanup();
  }
});

for (const independent of [false, true]) test(`explicit directory access failure is serious with independent operand: ${independent}`, async () => {
  const backing = await fixture(), host = tracked(backing);
  const denied = (await statFusePath(backing, "/home/user")).ino;
  const opendir = host.fs.opendir;
  host.fs.opendir = async (...args) => {
    if ((await backing.getattr(args[0])).ino === denied) throw new FsError("EACCES");
    return opendir(...args);
  };
  const result = await run(host.fs, independent ? ["/home/user", "/home/user/sub"] : ["/home/user"]);
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, independent ? "/home/user:\n\n/home/user/sub:\n" : "");
  assert.ok(result.stderr.includes("EACCES"), result.stderr);
  host.checkCleanup();
});

for (const code of ["EACCES", "ENOENT"] as const) test(`recursive child directory ${code} remains minor with independent operands`, async () => {
  const backing = await fixture(), host = tracked(backing);
  await mkdirFusePath(backing, "/readable");
  await writeFuseFile(backing, "/readable/leaf", new Uint8Array());
  const denied = (await statFusePath(backing, "/home/user/sub")).ino;
  const opendir = host.fs.opendir;
  host.fs.opendir = async (...args) => {
    if ((await backing.getattr(args[0])).ino === denied) throw new FsError(code);
    return opendir(...args);
  };
  const result = await run(host.fs, ["-R", "/home/user", "/readable"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "/home/user:\na\nb\nsub\n\n/home/user/sub:\n\n/readable:\nleaf\n");
  assert.ok(result.stderr.includes(code), result.stderr);
  host.checkCleanup();
});

test("recursive ancestor loops are serious and stop traversal without losing independent output", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/d");
  await symlinkFusePath(backing, ".", "/d/loop");
  await mkdirFusePath(backing, "/readable");
  await writeFuseFile(backing, "/readable/leaf", new Uint8Array());
  const host = tracked(backing), opendir = host.fs.opendir;
  let opened = 0;
  host.fs.opendir = async (...args) => { opened++; return opendir(...args); };
  const result = await run(host.fs, ["-LR", "/d", "/readable"], { limits: { maxRecursiveDirectoryDepth: 1 } });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "/d:\nloop\n\n/readable:\nleaf\n");
  assert.ok(result.stderr.includes("ELOOP"), result.stderr);
  assert.ok(result.stderr.includes("/d/loop"), result.stderr);
  assert.equal(opened, 2, "the ancestor is not opened again");
  host.checkCleanup();
});

// Recorded GNU coreutils 9.10: name-only -L does not inspect child referents.
for (const [flags, stdout] of [
  ["-L", "broken\ngood\n"],
  ["-1L", "broken\ngood\n"],
  ["-mL", "broken, good\n"],
] as const) test(`name-only ${flags} ignores dangling child referents`, async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/tree");
  await writeFuseFile(backing, "/tree/good", new Uint8Array([120]));
  await setattrFusePath(backing, "/tree/good", { mode: 0o644, mtimeNs: 1704164646000000000n });
  await symlinkFusePath(backing, "absent", "/tree/broken");
  const before = await statFusePath(backing, "/tree/good");
  const host = tracked(backing);
  assert.deepEqual(await run(host.fs, [flags, "/tree"]), { exitCode: 0, stdout, stderr: "" });
  assert.ok(!host.names.includes("broken"), "name output needs no child lookup");
  host.checkCleanup();
  assert.deepEqual(await statFusePath(backing, "/tree/good"), before);
  assert.deepEqual(await readFuseFile(backing, "/tree/good"), new Uint8Array([120]));
  assert.equal(await readlinkFusePath(backing, "/tree/broken"), "absent");
});

test("-L still inspects explicit operands and children needing metadata or types", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/tree/sub", { recursive: true });
  await symlinkFusePath(backing, "absent", "/tree/broken");
  const host = tracked(backing);
  for (const flags of ["-lL", "-nL", "-SL", "-tL", "-iL", "-sL", "-FL", "-pL", "-RL"]) {
    const result = await run(host.fs, [flags, "/tree"]);
    assert.equal(result.exitCode, 1, flags);
    assert.ok(result.stderr.includes("/tree/broken"), flags);
  }
  const operand = await run(host.fs, ["-L", "/tree/broken"]);
  assert.equal(operand.exitCode, 2);
  assert.equal(operand.stdout, "");
  assert.ok(operand.stderr.includes("/tree/broken"));
  host.checkCleanup();
});

test("-L retains referent classification, recursive traversal and listing limits", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/tree/sub", { recursive: true });
  await writeFuseFile(backing, "/tree/sub/leaf", new Uint8Array());
  await symlinkFusePath(backing, "sub", "/tree/link");
  const host = tracked(backing);
  assert.deepEqual(await run(host.fs, ["-pL", "/tree"]), { exitCode: 0, stdout: "link/\nsub/\n", stderr: "" });
  assert.deepEqual(await run(host.fs, ["-RL", "/tree"]), { exitCode: 0, stdout: "/tree:\nlink\nsub\n\n/tree/link:\nleaf\n\n/tree/sub:\nleaf\n", stderr: "" });
  for (const limits of [{ maxDirectoryEntries: 1 }, { maxOutputBytes: 1 }]) {
    const result = await run(host.fs, ["-L", "/tree"], { limits });
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("EFBIG"));
  }
  host.checkCleanup();
});
