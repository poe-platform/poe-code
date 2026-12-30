import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, setattrFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { headerBytes, paxRecord } from "./format.js";
import { createTarCommand, type TarLimits } from "./index.js";

async function run(fs: FuseFileSystem, args: string[], limits: Partial<TarLimits> = {}) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createTarCommand({ limits }).execute({
    command: "tar", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

function record(name: string, type: string, payload: Uint8Array) {
  return Buffer.concat([
    headerBytes({ name, type, size: payload.length, linkname: "", mode: 0o644, uid: 3, gid: 0, mtimeNs: 10000000000n }),
    payload, Buffer.alloc((512 - payload.length % 512) % 512),
  ]);
}
const global = record("GlobalHead", "g", Buffer.concat([paxRecord("uid", "42"), paxRecord("mtime", "100")]));
const original = Buffer.concat([global, record("a", "0", Buffer.from("a")), record("b", "0", Buffer.from("b")), Buffer.alloc(1024)]);

// GNU tar 1.35 reference: append/concatenate retain the global uid=42 and
// mtime=100 for subsequent USTAR members. Deleting a removes its preceding
// global header as well, leaving b with its base uid=3 and mtime=10.
for (const [args, names, contents, owners] of [
  [["-rf", "archive", "--format=ustar", "c"], "a\nb\nc\n", "abc", [42, 42, 42]],
  [["-uf", "archive", "--format=ustar", "a", "b"], "a\nb\nb\n", "abB", [42, 42, 42]],
  [["--delete", "-f", "archive", "a"], "b\n", "b", [3]],
  [["--delete", "-f", "archive", "b"], "a\n", "a", [42]],
  [["-Af", "archive", "other"], "a\nb\nd\n", "abd", [42, 42, 42]],
] as const) test(`tar mutates global PAX archives: ${args.join(" ")}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/archive", original);
    for (const [name, content, seconds] of [["a", "A", 50], ["b", "B", 200], ["c", "c", 200]] as const) {
      await writeFuseFile(fs, `/${name}`, Buffer.from(content));
      await setattrFusePath(fs, `/${name}`, { mtimeNs: BigInt(seconds) * 1_000_000_000n });
    }
    await writeFuseFile(fs, "/other", Buffer.concat([record("d", "0", Buffer.from("d")), Buffer.alloc(1024)]));
    assert.deepEqual(await run(fs, ["-tf", "archive"]), { exitCode: 0, stdout: "a\nb\n", stderr: "" });
    assert.deepEqual(await run(fs, [...args]), { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(await run(fs, ["-tf", "archive"]), { exitCode: 0, stdout: names, stderr: "" });
    assert.deepEqual(await run(fs, ["-xOf", "archive"]), { exitCode: 0, stdout: contents, stderr: "" });
    const listed = await run(fs, ["-tvf", "archive", "--numeric-owner"]);
    assert.equal(listed.exitCode, 0, listed.stderr);
    assert.deepEqual(listed.stdout.trimEnd().split("\n").map(line => line.split(" ")[1]), owners.map(uid => `${uid}/0`));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/other")), Buffer.concat([record("d", "0", Buffer.from("d")), Buffer.alloc(1024)]));
  } finally { await fs.destroy(); }
});

test("tar append retains trailing global records and local PAX overrides", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const local = record("PaxHeader", "x", paxRecord("uid", "7"));
    const tail = record("GlobalHead", "g", paxRecord("uid", "99"));
    await writeFuseFile(fs, "/archive", Buffer.concat([global, local, record("a", "0", Buffer.from("a")), tail, Buffer.alloc(1024)]));
    await writeFuseFile(fs, "/b", Buffer.from("b"));
    assert.deepEqual(await run(fs, ["-rf", "archive", "--format=ustar", "b"]), { exitCode: 0, stdout: "", stderr: "" });
    const listed = await run(fs, ["-tvf", "archive", "--numeric-owner"]);
    assert.equal(listed.exitCode, 0, listed.stderr);
    assert.deepEqual(listed.stdout.trimEnd().split("\n").map(line => line.split(" ")[1]), ["7/0", "99/0"]);
    assert.deepEqual(await run(fs, ["-xOf", "archive"]), { exitCode: 0, stdout: "ab", stderr: "" });
  } finally { await fs.destroy(); }
});

for (const mode of ["r", "u"]) test(`tar ${mode} creates a missing archive atomically`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/a", Buffer.from("a"));
    assert.deepEqual(await run(fs, [`-${mode}f`, "archive", "a"]), { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(await run(fs, ["-tf", "archive"]), { exitCode: 0, stdout: "a\n", stderr: "" });
    assert.deepEqual(await run(fs, ["-xOf", "archive"]), { exitCode: 0, stdout: "a", stderr: "" });
    const failed = await run(fs, [`-${mode}f`, "missing", "a"], { maxArchiveBytes: 1024 });
    assert.equal(failed.exitCode, 2);
    assert.ok(failed.stderr.includes("archive byte limit"), failed.stderr);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString()).sort(), ["a", "archive"]);
  } finally { await fs.destroy(); }
});

test("tar bounds global metadata without changing the archive", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/archive", original);
    const result = await run(fs, ["--delete", "-f", "archive", "a"], { maxPaxBytes: 8 });
    assert.equal(result.exitCode, 2);
    assert.ok(result.stderr.includes("extended header byte limit"), result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/archive")), original);
  } finally { await fs.destroy(); }
});

test("tar does not replace an archive created concurrently with append", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/a", Buffer.from("a"));
    const view = new Proxy(fs, { get(target, property) {
      if (property === "publish") return async (...args: Parameters<NonNullable<FuseFileSystem["publish"]>>) => {
        assert.equal(args[3].expected, null);
        await writeFuseFile(fs, "/archive", Buffer.from("concurrent"));
        return fs.publish!(...args);
      };
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const result = await run(view, ["-rf", "archive", "a"]);
    assert.equal(result.exitCode, 2);
    assert.ok(result.stderr.includes("EEXIST"), result.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/archive")).toString(), "concurrent");
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString()).sort(), ["a", "archive"]);
  } finally { await fs.destroy(); }
});

test("tar update leaves a global PAX archive unchanged when no source is newer", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/archive", original);
    await writeFuseFile(fs, "/a", Buffer.from("A"));
    await setattrFusePath(fs, "/a", { mtimeNs: 50_000_000_000n });
    assert.deepEqual(await run(fs, ["-uf", "archive", "a"]), { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/archive")), original);
  } finally { await fs.destroy(); }
});
