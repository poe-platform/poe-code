import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { FsError, linkFusePath, mkdirFusePath, readFuseFile, resolveFusePath, setattrFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createTarCommand, type TarLimits } from "./index.js";
import { headerBytes } from "./format.js";
import reference from "./fixtures/cli-reference.json" with { type: "json" };

async function run(fs: FuseFileSystem, args: string[], env: Record<string, string> = {}, limits: Partial<TarLimits> = {}) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createTarCommand({ limits }).execute({
    command: "tar", args: values.args, argumentValues: values, cwd: "/", env, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

async function fixture(fs: FuseFileSystem) {
  const chunks = reference.names.flatMap(name => [
    headerBytes({ name, type: "0", linkname: "", size: 3, mode: 0o600, uid: 123, gid: 456, uname: "alice", gname: "staff", mtimeNs: 1577934245000000000n }),
    Buffer.from("hi\n"), Buffer.alloc(509),
  ]);
  await writeFuseFile(fs, "/archive", Buffer.concat([...chunks, Buffer.alloc(1024)]));
}

test("tar defaults to GNU headers and twenty-block records, with explicit PAX/single-block overrides", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/plain", Buffer.from("hi\n"));
    assert.deepEqual(await run(fs, ["cf", "archive", "--mtime=@1577934245", "plain"]), { exitCode: 0, stdout: "", stderr: "" });
    const bytes = Buffer.from(await readFuseFile(fs, "/archive"));
    assert.equal(bytes.length, reference.recordBytes);
    assert.equal(bytes.subarray(257, 265).toString(), reference.magic);
    assert.deepEqual(await run(fs, ["xOf", "archive"]), { exitCode: 0, stdout: "hi\n", stderr: "" });
    assert.equal((await run(fs, ["cf", "archive", "--format=pax", "-b1", "--mtime=@1.5", "plain"])).exitCode, 0);
    assert.equal((await run(fs, ["tvf", "archive", "--full-time", "--utc"])).stdout.includes("1970-01-01 00:00:01.5"), true);
    assert.equal((await readFuseFile(fs, "/archive")).length % 512, 0);
  } finally { await fs.destroy(); }
});

for (const { zone, flags, ...expected } of reference.listing) test(`tar verbose listing uses ${zone} ${flags.join(" ")}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try { await fixture(fs); assert.deepEqual(await run(fs, ["tvf", "archive", ...flags, "plain"], { TZ: zone }), expected); }
  finally { await fs.destroy(); }
});
for (const { locale, style, ...expected } of reference.quoting) test(`tar ${style} quoting in ${locale}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try { await fixture(fs); assert.deepEqual(await run(fs, ["tf", "archive", `--quoting-style=${style}`], { LC_ALL: locale }), expected); }
  finally { await fs.destroy(); }
});

test("tar applies quoted TAR_OPTIONS before command-line options, including old-style flags", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/a b", Buffer.from("hi\n"));
    const env = { TAR_OPTIONS: '--format=pax --blocking-factor=1 --mtime="2020-01-02 03:04:05" --owner=alice:123 --exclude=skip\\ me' };
    assert.deepEqual(await run(fs, ["cf", "archive", "--format=gnu", "a b"], env), { exitCode: 0, stdout: "", stderr: "" });
    const bytes = Buffer.from(await readFuseFile(fs, "/archive"));
    assert.equal(bytes.length, 2048);
    assert.equal(bytes.subarray(257, 265).toString(), reference.magic);
    assert.deepEqual(await run(fs, ["-t"], { TAR_OPTIONS: '-f archive --quoting-style="shell-always"' }), { exitCode: 0, stdout: "'a b'\n", stderr: "" });
    assert.deepEqual(await run(fs, ["tf", "archive"], Object.create({ TAR_OPTIONS: "--unsupported" }) as Record<string, string>), { exitCode: 0, stdout: "a b\n", stderr: "" });
  } finally { await fs.destroy(); }
});
for (const value of ['--file="unterminated', '--file=trailing\\', '--checkpoint-action=exec=touch', '--format=' + 'x'.repeat(128)]) test(`tar rejects invalid or oversized TAR_OPTIONS: ${value.slice(0, 30)}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/archive", Buffer.from("keep"));
    const result = await run(fs, ["cf", "archive", "missing"], { TAR_OPTIONS: value }, { maxArgumentBytes: 128 });
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/archive")).toString(), "keep");
  } finally { await fs.destroy(); }
});

for (const fault of ["lookup", "open", "getattr", "read", "opendir", "readlink"] as const) test(`tar --ignore-failed-read continues after source ${fault} failure`, async () => {
  const backing = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(backing, "/bad", Buffer.from("bad"));
    await writeFuseFile(backing, "/good", Buffer.from("good"));
    if (fault === "readlink") await symlinkFusePath(backing, "bad", "/link");
    if (fault === "opendir") await mkdirFusePath(backing, "/dir");
    const node = await resolveFusePath(backing, fault === "opendir" ? "/dir" : fault === "readlink" ? "/link" : "/bad", { followFinal: false });
    const fs: FuseFileSystem = { ...backing,
      async lookup(...args) { if (fault === "lookup" && Buffer.from(args[1]).toString() === "bad") throw new FsError("EACCES"); return backing.lookup(...args); },
      async getattr(...args) { if (fault === "getattr" && args[0] === node.ino) throw new FsError("EIO"); return backing.getattr(...args); },
      async open(...args) { if (fault === "open" && args[0] === node.ino) throw new FsError("EACCES"); return backing.open(...args); },
      async read(...args) { if (fault === "read" && args[0] === node.ino) throw new FsError("EIO"); return backing.read(...args); },
      async readlink(...args) { if (fault === "readlink" && args[0] === node.ino) throw new FsError("EIO"); return backing.readlink!(...args); },
      async opendir(...args) { if (fault === "opendir" && args[0] === node.ino) throw new FsError("EACCES"); return backing.opendir(...args); },
    };
    const input = fault === "opendir" ? "dir" : fault === "readlink" ? "link" : "bad";
    const strict = await run(fs, ["cf", "archive", input, "good"]);
    assert.equal(strict.exitCode, 2);
    const result = await run(fs, ["cf", "archive", "--ignore-failed-read", input, "good"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stderr, /Warning:/);
    assert.deepEqual(await run(backing, ["xOf", "archive", "good"]), { exitCode: 0, stdout: "good", stderr: "" });
    if (fault === "read") assert.deepEqual(await run(backing, ["xOf", "archive", "bad"]), { exitCode: 0, stdout: "\0\0\0", stderr: "" });
    await node.forget();
  } finally { await backing.destroy(); }
});

test("tar --ignore-failed-read retains entry and archive byte limits", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/file", Buffer.from("payload"));
    await writeFuseFile(fs, "/archive", Buffer.from("keep"));
    for (const limits of [{ maxEntryBytes: 2 }, { maxArchiveBytes: 2048 }]) {
      const result = await run(fs, ["cf", "archive", "--ignore-failed-read", "file"], {}, limits);
      assert.equal(result.exitCode, 2);
      assert.match(result.stderr, /limit exceeded/);
      assert.equal(Buffer.from(await readFuseFile(fs, "/archive")).toString(), "keep");
    }
  } finally { await fs.destroy(); }
});

for (const format of ["gnu", "pax"]) test(`tar update compares source times at ${format} precision`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/file", Buffer.from("one"));
    await setattrFusePath(fs, "/file", { mtimeNs: 1_500_000_000n });
    assert.equal((await run(fs, ["cf", "archive", `--format=${format}`, "file"])).exitCode, 0);
    const before = await readFuseFile(fs, "/archive");
    assert.equal((await run(fs, ["uf", "archive", "file"])).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/archive"), before);
    await setattrFusePath(fs, "/file", { mtimeNs: 1_600_000_000n });
    assert.equal((await run(fs, ["uf", "archive", "file"])).exitCode, 0);
    assert.equal((await run(fs, ["tf", "archive"])).stdout, format === "pax" ? "file\nfile\n" : "file\n");
  } finally { await fs.destroy(); }
});

test("tar ignored opens do not emit dangling hardlinks or advance an incremental snapshot", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/tree");
    await writeFuseFile(fs, "/tree/bad", Buffer.from("bad"));
    await linkFusePath(fs, "/tree/bad", "/tree/alias");
    await writeFuseFile(fs, "/tree/good", Buffer.from("good"));
    assert.equal((await run(fs, ["cf", "initial", "-g", "snapshot", "tree"])).exitCode, 0);
    const snapshot = await readFuseFile(fs, "/snapshot");
    const node = await resolveFusePath(fs, "/tree/bad");
    try {
      const view: FuseFileSystem = { ...fs, async open(...args) { if (args[0] === node.ino) throw new FsError("EACCES"); return fs.open(...args); } };
      const result = await run(view, ["cf", "archive", "--ignore-failed-read", "--level=0", "-g", "snapshot", "tree"]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(await readFuseFile(fs, "/snapshot"), snapshot);
      assert.equal((await run(fs, ["tf", "archive"])).stdout, "tree/\ntree/good\n");
      assert.equal((await run(fs, ["xOf", "archive", "tree/good"])).stdout, "good");
    } finally { await node.forget(); }
  } finally { await fs.destroy(); }
});

for (const fault of ["read", "publish", "abort"] as const) test(`tar ignore-failed-read does not suppress ${fault} boundary failures`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/file", Buffer.from("payload"));
    await writeFuseFile(fs, "/archive", Buffer.from("keep"));
    const view: FuseFileSystem = { ...fs,
      async read(...args) { if (fault === "read") throw new FsError("EFBIG"); if (fault === "abort") throw new DOMException("cancelled", "AbortError"); return fs.read(...args); },
      async publish(...args) { if (fault === "publish") throw new FsError("EACCES"); return fs.publish!(...args); },
    };
    assert.equal((await run(view, ["cf", "archive", "--ignore-failed-read", "file"])).exitCode, 2);
    assert.equal(Buffer.from(await readFuseFile(fs, "/archive")).toString(), "keep");
  } finally { await fs.destroy(); }
});
