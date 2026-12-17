import { mkdirFusePath, symlinkFusePath, renameFusePath } from "@poe-code/safe-fs/runtime-core";
import type { FuseInode } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { FsError, type FuseFileSystem } from "@poe-code/safe-fs";
import { filesystem, run } from "./helpers.test-support.js";

for (const type of ["character", "fifo"] as const) test(`diff reads a top-level ${type} input without relying on stat size`, async () => {
  const fs = await filesystem({ stream: "a\nb\n", file: "a\nb\n" });
  const core = fs;
  const streams = new Set<FuseInode>();
  const view: FuseFileSystem = {
    ...core,
    async lookup(...args) {
      const entry = await core.lookup(...args);
      if (new TextDecoder().decode(args[1]) !== "stream") return entry;
      streams.add(entry.ino);
      return { ...entry, attr: { ...entry.attr, type, size: 0n } };
    },
    async getattr(...args) {
      const attr = await core.getattr(...args);
      return streams.has(args[0]) ? { ...attr, type, size: 0n } : attr;
    },
    open: (ino, options) => core.open(ino, { access: options?.access ?? "read", ...(options?.signal ? { signal: options.signal } : {}) }),
  };
  for (const args of [["stream", "file"], ["file", "stream"]]) {
    const result = await run("diff", ["-u", ...args], { fs: view });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
  }
  const limited = await run("diff", ["-u", "stream", "file"], { fs: view, options: { maxInputBytes: 3 } });
  assert.equal(limited.exitCode, 2);
  assert.equal(limited.stdout, "");
  assert.equal(limited.stderr, "diff: EFBIG: output exceeds maxBytes, collectBytes\n");
});

test("recursive diff reports character special files without reading them", async () => {
  const fs = await filesystem({ "left/file": "", "right/file": "content\n" });
  const core = fs;
  const left = await core.lookup(core.root, new TextEncoder().encode("work"));
  const directory = await core.lookup(left.ino, new TextEncoder().encode("left"));
  const view: FuseFileSystem = {
    ...core,
    async lookup(...args) {
      const entry = await core.lookup(...args);
      return args[0] === directory.ino ? { ...entry, attr: { ...entry.attr, type: "character" } } : entry;
    },
    read: async () => { throw new Error("Must not read a nested device"); },
  };
  const result = await run("diff", ["-r", "left", "right"], { fs: view });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(result.stdout, "File left/file is a character special file while file right/file is a regular file\n");
  assert.equal(result.stderr, "");
});

test("diff no-dereference preserves symbolic-link comparison for stdin aliases", async () => {
  const fs = await filesystem({ file: "same\n" });
  await mkdirFusePath(fs, "/dev/fd", { recursive: true });
  for (const path of ["/dev/stdin", "/dev/fd/0"]) {
    await symlinkFusePath(fs, "/work/file", path);
    const result = await run("diff", ["--no-dereference", path, "file"], { fs: fs, input: "same\n" });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, `File ${path} is a symbolic link while file file is a regular file\n`);
    assert.equal(result.stderr, "");
  }
});

for (const acquisition of [false, true]) test(`diff pins input across ancestor swap during ${acquisition ? "acquisition" : "handle read"}`, async () => {
  const fs = await filesystem({ "left/sub/a": "same\n", "right/sub/a": "same\n", "private/a": "SECRET_ORIGIN_KEY\n" });
  const core = fs;
  let swapped = false;
  const swap = async () => {
    if (swapped) return;
    swapped = true;
    await renameFusePath(fs, "/work/left/sub", "/work/left/retired");
    await symlinkFusePath(fs, "/work/private", "/work/left/sub");
  };
  const view: FuseFileSystem = {
    ...core,
    async open(...args) { if (acquisition) await swap(); return core.open(...args); },
    async read(...args) { if (!acquisition) await swap(); return core.read(...args); },
  };
  const result = await run("diff", ["-u", "left/sub/a", "right/sub/a"], { fs: view });
  assert.equal(swapped, true);
  assert.equal(result.stdout.includes("SECRET_ORIGIN_KEY"), false);
  assert.equal(result.exitCode, acquisition ? 2 : 0, result.stderr);
});

test("diff fails closed when the core refuses retained file opens", async () => {
  const fs = await filesystem({ left: "same\n", right: "same\n" });
  const view: FuseFileSystem = { ...fs, async open() { throw new FsError("ENOTSUP"); } };
  const result = await run("diff", ["left", "right"], { fs: view });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /ENOTSUP/u);
});

test("directory loop detection follows retained canonical paths", async () => {
  const fs = await filesystem();
  await mkdirFusePath(fs, "/work/left");
  await mkdirFusePath(fs, "/work/right");
  await symlinkFusePath(fs, ".", "/work/left/loop");
  await symlinkFusePath(fs, ".", "/work/right/loop");
  const result = await run("diff", ["-r", "left", "right"], { fs: fs, options: { maxFiles: 8 } });
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /left\/loop: recursive directory loop/u);
});

for (const guards of ["unversioned", "unsupported"] as const) test(`diff rejects ${guards} regular files before emitting comparison output`, async () => {
  const fs = await filesystem({ left: "ABC", right: "XYZ" });
  let reads = 0;
  const view: FuseFileSystem = {
    ...fs,
    async lookup(...args) {
      const entry = await fs.lookup(...args);
      if (guards !== "unversioned") return entry;
      const { revision: ignoredRevision, ...attr } = entry.attr;
      return { ...entry, attr };
    },
    async getattr(ino, fh, options) {
      if (guards === "unsupported" && options?.expected) throw new FsError("ENOTSUP");
      const attr = await fs.getattr(ino, fh, options);
      if (guards !== "unversioned") return attr;
      const { revision: ignoredRevision, ...unversioned } = attr;
      return unversioned;
    },
    async read(...args) { reads++; return fs.read(...args); },
  };
  const result = await run("diff", ["-u", "left", "right"], { fs: view });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "diff: diff input requires revision guards\n");
  assert.equal(reads, 0);
});
