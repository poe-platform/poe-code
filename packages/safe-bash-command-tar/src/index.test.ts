import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createMemoryFuseFileSystem, createS3FuseFileSystem, MockS3Client, createS3Transport, createWebDavFuseFileSystem } from "@poe-code/safe-fs";
import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, removeFusePath, renameFusePath, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type CommandDefinition, type FuseFileSystem } from "safe-bash-contracts";
import { createTarCommand, createTarCommands, tarCommands } from "./index.js";
import { headerBytes, paxRecord, parseHeader, parsePax, applyPax } from "./format.js";

test("tar preserves an existing archive's permissions when replacing its inode", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/f", new TextEncoder().encode("new"));
    await writeFuseFile(fs, "/archive", new TextEncoder().encode("old"));
    await setattrFusePath(fs, "/archive", { mode: 0o640 });
    await linkFusePath(fs, "/archive", "/alias");
    assert.deepEqual(await run(createTarCommand(), ["cf", "archive", "f"], "", fs), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal((await statFusePath(fs, "/archive")).mode! & 0o7777, 0o640);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/alias")), "old");
    assert.equal((await run(createTarCommand(), ["xOf", "archive"], "", fs)).stdout, "new");
    assert.equal((await run(createTarCommand(), ["cf", "fresh", "f"], "", fs)).exitCode, 0);
    assert.equal((await statFusePath(fs, "/fresh")).mode! & 0o7777, 0o666);
  } finally { await fs.destroy(); }
});

test("tar identifies the symlink ancestor that prevents extraction", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/dest");
    await mkdirFusePath(fs, "/outside");
    await symlinkFusePath(fs, "/outside", "/dest/link");
    const archive = Buffer.concat([headerBytes({ name: "link/file", type: "0", linkname: "", size: 0, mode: 0o644, uid: 0, gid: 0, mtimeNs: 0n }), new Uint8Array(1024)]);
    await writeFuseFile(fs, "/archive", archive);
    assert.deepEqual(await run(createTarCommand(), ["xf", "archive", "-C", "dest"], "", fs), {
      exitCode: 2, stdout: "", stderr: "tar: unsafe non-directory or symlink ancestor: /dest/link\n",
    });
    assert.deepEqual(await readFuseDirectory(fs, "/outside"), []);
    assert.equal(await readlinkFusePath(fs, "/dest/link"), "/outside");
  } finally { await fs.destroy(); }
});

test("tar excludes VCS metadata and backup files from a source tree", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const dir of ["/s/.git", "/s/src"]) await mkdirFusePath(fs, dir, { recursive: true });
  for (const name of [".gitignore", ".git/c", "src/f", "x~", ".#lock", "#autosave#"]) await writeFuseFile(fs, `/s/${name}`, new Uint8Array());
  const created = await run(createTarCommand(), ["cf", "t.tar", "--exclude-vcs", "--exclude-backups", "s"], "", fs);
  assert.deepEqual(created, { exitCode: 0, stdout: "", stderr: "" });
  const listed = await run(createTarCommand(), ["tf", "t.tar"], "", fs);
  assert.equal(listed.exitCode, 0, listed.stderr);
  assert.equal(listed.stdout.trimEnd().split("\n").sort().join("\n"), "s/\ns/src/\ns/src/f");
});

for (const [file, contents, excluded, retained] of [
  [".gitignore", "# comment\n*.log\n\\#secret\n", ["a.log", "#secret", "sub/a.log"], ["keep", "sub/keep"]],
  [".cvsignore", "*.log *.tmp\n", ["a.log", "a.tmp"], ["sub/a.log", "keep"]],
  [".bzrignore", "*.log\n!keep.log\nRE:.*[.]tmp$\n", ["a.log", "a.tmp", "sub/a.log"], ["keep.log", "sub/keep.log"]],
  [".hgignore", "# comment\n.*[.]tmp$\nsyntax: glob\n*.log\n", ["a.tmp", "sub/a.tmp", "a.log"], ["keep", "sub/keep"]],
] as const) test(`tar reads ${file} with --exclude-vcs-ignores`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/s/sub", { recursive: true });
  await mkdirFusePath(fs, "/other");
  await writeFuseFile(fs, `/s/${file}`, new TextEncoder().encode(contents));
  for (const name of [...excluded, ...retained]) await writeFuseFile(fs, `/s/${name}`, new Uint8Array());
  await writeFuseFile(fs, "/other/a.log", new Uint8Array());
  const created = await run(createTarCommand(), ["cf", "t.tar", "--exclude-vcs-ignores", "s", "other"], "", fs);
  assert.equal(created.exitCode, 0, created.stderr);
  const listed = await run(createTarCommand(), ["tf", "t.tar"], "", fs);
  assert.equal(listed.exitCode, 0, listed.stderr);
  const names = listed.stdout.trimEnd().split("\n");
  for (const name of excluded) assert.ok(!names.includes(`s/${name}`), name);
  for (const name of [...retained, file]) assert.ok(names.includes(`s/${name}`), name);
  assert.ok(names.includes("other/a.log"));
});

test("tar honors trailing slashes in Mercurial directory ignores", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/s/build", { recursive: true });
  await writeFuseFile(fs, "/s/build/output", new Uint8Array());
  await writeFuseFile(fs, "/s/.hgignore", new TextEncoder().encode("syntax: glob\nbuild/\n"));
  const result = await run(createTarCommand(), ["cf", "t.tar", "--exclude-vcs-ignores", "s"], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await run(createTarCommand(), ["tf", "t.tar"], "", fs)).stdout, "s/\ns/.hgignore\n");
});

test("tar reads nested ignore files even when excluding VCS metadata", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/s/sub", { recursive: true });
  await mkdirFusePath(fs, "/s/other");
  await writeFuseFile(fs, "/s/sub/.gitignore", new TextEncoder().encode("hidden\n"));
  for (const name of ["sub/hidden", "sub/keep", "other/hidden"]) await writeFuseFile(fs, `/s/${name}`, new Uint8Array());
  const result = await run(createTarCommand(), ["cf", "t.tar", "--sort=name", "--exclude-vcs", "--exclude-vcs-ignores", "s"], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await run(createTarCommand(), ["tf", "t.tar"], "", fs)).stdout, "s/\ns/other/\ns/other/hidden\ns/sub/\ns/sub/keep\n");
});

for (const [limits, contents, diagnostic] of [
  [{ maxFilesFromBytes: 4 }, "abc\n", "VCS ignore file byte limit"],
  [{ maxMembers: 8 }, "a\nb\nc\nd\ne\n", "exclude pattern limit"],
  [{ maxPatternSteps: 2 }, "*.log\n", "exclude pattern work limit"],
] as const) test(`tar bounds VCS ignores: ${diagnostic}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/s/sub", { recursive: true });
  for (const dir of ["/s", "/s/sub"]) await writeFuseFile(fs, `${dir}/.gitignore`, new TextEncoder().encode(contents));
  const result = await run(createTarCommand({ limits }), ["cf", "t.tar", "--exclude-vcs-ignores", "s"], "", fs);
  assert.equal(result.exitCode, 2);
  assert.ok(result.stderr.includes(diagnostic), result.stderr);
  await assert.rejects(statFusePath(fs, "/t.tar"));
});

// Recorded GNU tar 1.35 behavior: EOF between members is accepted, including
// a partial next header. Payload and full-header corruption remain errors.
for (const trailing of [0, 1, 100, 511]) for (const mode of ["tf", "xOf"]) test(`tar ${mode} accepts ${trailing} bytes of a trailing header`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const header = headerBytes({ name: "a.txt", type: "0", linkname: "", size: 3, mode: 0o644, uid: 0, gid: 0, mtimeNs: 0n });
    await writeFuseFile(fs, "/archive", Buffer.concat([header, Buffer.from("hi\n"), Buffer.alloc(509), header.subarray(0, trailing)]));
    assert.deepEqual(await run(createTarCommand(), [mode, "archive"], "", fs), {
      exitCode: 0, stdout: mode === "tf" ? "a.txt\n" : "hi\n", stderr: "",
    });
  } finally { await fs.destroy(); }
});

for (const defect of ["first header", "payload", "padding", "checksum", "extended header", "mutation"] as const) test(`tar rejects incomplete archives: ${defect}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const header = headerBytes({ name: "a.txt", type: "0", linkname: "", size: 3, mode: 0o644, uid: 0, gid: 0, mtimeNs: 0n });
    const member = Buffer.concat([header, Buffer.from("hi\n"), Buffer.alloc(509)]);
    const badHeader = header.slice(); badHeader[0] = 0;
    const extended = headerBytes({ name: "PaxHeader", type: "x", linkname: "", size: 0, mode: 0o644, uid: 0, gid: 0, mtimeNs: 0n });
    const archive = defect === "first header" ? header.subarray(0, 100)
      : defect === "payload" ? member.subarray(0, 514)
      : defect === "padding" ? member.subarray(0, 515)
      : Buffer.concat([member, ...(defect === "extended header" ? [extended] : []), defect === "checksum" ? badHeader : header.subarray(0, 100)]);
    await writeFuseFile(fs, "/archive", archive);
    const result = await run(createTarCommand(), defect === "mutation" ? ["--delete", "-f", "archive", "a.txt"] : ["tf", "archive"], "", fs);
    assert.equal(result.exitCode, 2);
    const diagnostic = defect === "checksum" ? "header checksum mismatch" : defect === "extended header" ? "orphan extended header" : "truncated archive";
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/archive"), new Uint8Array(archive));
  } finally { await fs.destroy(); }
});

for (const trailing of ["junk", "padding", "archive"] as const) {
  for (const mode of ["tf", "xOf"]) test(`tar ${mode} ignores trailing ${trailing} after the end marker`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/a", new TextEncoder().encode("hi\n"));
    const created = await run(createTarCommand(), ["cf", "t.tar", "a"], "", fs);
    assert.equal(created.exitCode, 0, created.stderr);
    const archive = await readFuseFile(fs, "/t.tar");
    const suffix = trailing === "archive" ? archive
      : trailing === "padding" ? new Uint8Array(3) : new TextEncoder().encode("junk");
    await writeFuseFile(fs, "/t.tar", Buffer.concat([archive, suffix]));
    const result = await run(createTarCommand(), [mode, "t.tar"], "", fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, mode === "tf" ? "a\n" : "hi\n");
  });
}

for (const members of [["a", "nope"], ["nope", "a"], ["nope"]]) test(`tar --ignore-failed-read warns and succeeds: ${members.join(" ")}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new TextEncoder().encode("hi\n"));
  const created = await run(createTarCommand(), ["cf", "t.tar", "--ignore-failed-read", ...members], "", fs);
  assert.deepEqual(created, { exitCode: 0, stdout: "", stderr: "tar: nope: Warning: Cannot stat: No such file or directory\n" });
  const listed = await run(createTarCommand(), ["tf", "t.tar"], "", fs);
  assert.deepEqual(listed, { exitCode: 0, stdout: members.includes("a") ? "a\n" : "", stderr: "" });
  if (members.includes("a")) {
    assert.deepEqual(await run(createTarCommand(), ["xOf", "t.tar", "a"], "", fs), { exitCode: 0, stdout: "hi\n", stderr: "" });
  }
});

for (const members of [["f", "nope"], ["nope", "f"], ["nope"]]) test(`tar publishes valid members despite missing inputs: ${members.join(" ")}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/f", new TextEncoder().encode("1\n"));
  const created = await run(createTarCommand(), ["cf", "t.tar", ...members], "", fs);
  assert.equal(created.exitCode, 2);
  assert.equal(created.stdout, "");
  assert.ok(created.stderr.includes("nope: Cannot stat: No such file or directory"));
  assert.ok(created.stderr.includes("Exiting with failure status due to previous errors"));
  const listed = await run(createTarCommand(), ["tf", "t.tar"], "", fs);
  assert.equal(listed.exitCode, 0, listed.stderr);
  assert.equal(listed.stderr, "");
  assert.equal(listed.stdout, members.includes("f") ? "f\n" : "");
  if (members.includes("f")) {
    const extracted = await run(createTarCommand(), ["xOf", "t.tar", "f"], "", fs);
    assert.equal(extracted.exitCode, 0, extracted.stderr);
    assert.equal(extracted.stdout, "1\n");
  }
});

for (const [archive, flag, destination] of [
  ["pkg.tar", "--one-top-level", "pkg"],
  ["pkg.tar", "--one-top-level=top", "top"],
  ["pkg.tar.gz", "--one-top-level", "pkg"],
  ["pkg.tgz", "--one-top-level", "pkg"],
  ["pkg.tar.xz", "--one-top-level", "pkg"],
  ["pkg.tar.bz2", "--one-top-level", "pkg"],
  ["pkg.tar.zst", "--one-top-level", "pkg"],
  ["pkg.tar", "--one-top-level=nested/top", "nested/top"],
  ["pkg.tar", "--one-top-level=", ""],
] as const) test(`tar extracts ${archive} with ${flag}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/archives");
  await mkdirFusePath(fs, "/out");
  await writeFuseFile(fs, "/a", Buffer.from("hi\n"));
  const created = await run(createTarCommand(), ["cf", `/archives/${archive}`, "a"], "", fs);
  assert.equal(created.exitCode, 0, created.stderr);
  await removeFusePath(fs, "/a");
  const extracted = await run(createTarCommand(), ["xf", `/archives/${archive}`, "-C", "/out", flag, "a"], "", fs);
  assert.deepEqual(extracted, { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/out/${destination ? destination + "/" : ""}a`)), "hi\n");
});

for (const archive of ["-", "unknown", ".tar"]) test(`tar requires an explicit top-level directory for ${archive}`, async () => {
  const result = await run(createTarCommand(), ["xf", archive, "--one-top-level"]);
  assert.equal(result.exitCode, 2);
  assert.ok(result.stderr.includes("Cannot deduce top-level directory name"), result.stderr);
});

test("tar extracts stdin into an explicit top-level directory", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", Buffer.from("hi\n"));
  const created = await run(createTarCommand(), ["cf", "-", "a"], "", fs);
  assert.equal(created.exitCode, 0, created.stderr);
  const result = await run(createTarCommand(), ["xf", "-", "--one-top-level=top"], created.stdout, fs);
  assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/top/a")), "hi\n");
});

test("tar keeps existing top-level prefixes and relocates hardlinks", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/top");
  await mkdirFusePath(fs, "/out");
  await writeFuseFile(fs, "/top/a", Buffer.from("hi\n"));
  await linkFusePath(fs, "/top/a", "/top/b");
  await symlinkFusePath(fs, "a", "/top/link");
  const created = await run(createTarCommand(), ["cf", "pkg.tar", "top/a", "top/b", "top/link"], "", fs);
  assert.equal(created.exitCode, 0, created.stderr);
  const result = await run(createTarCommand(), ["xf", "pkg.tar", "-C", "/out", "--one-top-level=top"], "", fs);
  assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out/top/b")), "hi\n");
  assert.equal(await readlinkFusePath(fs, "/out/top/link"), "a");
  assert.equal((await statFusePath(fs, "/out/top/a")).ino, (await statFusePath(fs, "/out/top/b")).ino);
});

for (const kind of ["file", "symlink"]) test(`tar refuses a ${kind} as the top-level directory`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/out");
  await mkdirFusePath(fs, "/outside");
  await writeFuseFile(fs, "/a", Buffer.from("hi\n"));
  assert.equal((await run(createTarCommand(), ["cf", "pkg.tar", "a"], "", fs)).exitCode, 0);
  if (kind === "file") await writeFuseFile(fs, "/out/top", Buffer.from("keep"));
  else await symlinkFusePath(fs, "/outside", "/out/top");
  const result = await run(createTarCommand(), ["xf", "pkg.tar", "-C", "/out", "--one-top-level=top"], "", fs);
  assert.equal(result.exitCode, 2);
  assert.deepEqual(await readFuseDirectory(fs, "/outside"), []);
  if (kind === "file") assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out/top")), "keep");
  else assert.equal(await readlinkFusePath(fs, "/out/top"), "/outside");
});

test("tar displays top-level names after transforms and stripping", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/source");
  await mkdirFusePath(fs, "/out");
  await writeFuseFile(fs, "/source/a", Buffer.from("hi\n"));
  assert.equal((await run(createTarCommand(), ["cf", "pkg.tar", "source/a"], "", fs)).exitCode, 0);
  const result = await run(createTarCommand(), ["xvf", "pkg.tar", "-C", "/out", "--one-top-level=top",
    "--strip-components=1", "--transform=s,a,b,", "--show-transformed-names"], "", fs);
  assert.deepEqual(result, { exitCode: 0, stdout: "top/b\n", stderr: "" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out/top/b")), "hi\n");
});

test("tar refuses links escaping the selected top-level directory", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/out");
  await writeFuseFile(fs, "/out/a", Buffer.from("keep"));
  await symlinkFusePath(fs, "../a", "/link");
  assert.equal((await run(createTarCommand(), ["cf", "pkg.tar", "link"], "", fs)).exitCode, 0);
  const result = await run(createTarCommand(), ["xf", "pkg.tar", "-C", "/out", "--one-top-level=top"], "", fs);
  assert.equal(result.exitCode, 2);
  assert.ok(result.stderr.includes("symlink target escapes extraction root"), result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out/a")), "keep");
  await assert.rejects(statFusePath(fs, "/out/top/link", { followFinal: false }), { code: "ENOENT" });
});

test("tar lists and extracts the legacy Opus release archive", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/archive.tar.gz", await readFile(new URL("../../media-codecs/vendor/sources/opus-1.5.2.tar.gz", import.meta.url)));
  const listed = await run(createTarCommand(), ["-tzf", "/archive.tar.gz"], "", fs);
  assert.equal(listed.exitCode, 0, listed.stderr);
  const names = listed.stdout.trimEnd().split("\n");
  assert.equal(names.length, 502);
  assert.equal(names[0], "opus-1.5.2/");
  assert.ok(names.includes("opus-1.5.2/README"));
  const extracted = await run(createTarCommand(), ["-xOzf", "/archive.tar.gz", "opus-1.5.2/README"], "", fs);
  assert.equal(extracted.exitCode, 0, extracted.stderr);
  assert.equal(createHash("sha256").update(extracted.stdout).digest("hex"), "9bdf02594da8c33af8b7bdb7a2ac98f6fdc6abc71d5fb198e7b186286a681dca");
});

for (const defect of ["checksum", "magic", "mode", "numeric"] as const) test(`tar rejects legacy headers with invalid ${defect}`, () => {
  const header = headerBytes({ name: "file", type: "0", linkname: "", size: 0, mode: 0o644, uid: 0, gid: 0, mtimeNs: 0n });
  header.fill(0, 257, 265);
  if (defect === "magic") header[257] = 1;
  if (defect === "mode") header.set(new TextEncoder().encode("0010000\0"), 100);
  if (defect === "numeric") header[100] = 57;
  header.fill(32, 148, 156);
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.set(new TextEncoder().encode(`${checksum.toString(8).padStart(6, "0")}\0 `), 148);
  if (defect === "checksum") header[0] = 0;
  const expected = { checksum: /checksum mismatch/, magic: /unsupported archive format/, mode: /invalid archive permission bits/, numeric: /invalid octal numeric field/ };
  assert.throws(() => parseHeader(header), expected[defect]);
});

for (const type of ["x", "g"]) test(`tar lists and extracts unknown ${type} PAX metadata`, async () => {
  const fs = createMemoryFuseFileSystem();
  const metadata = paxRecord("vendor.meta", "hello");
  const data = new TextEncoder().encode("one\n");
  const entry = { name: "a.txt", type: "0", linkname: "", size: data.length, mode: 0o644, uid: 0, gid: 0, mtimeNs: 0n };
  await writeFuseFile(fs, "/archive.tar", Buffer.concat([
    headerBytes({ ...entry, name: "PaxHeader", type, size: metadata.length }),
    metadata, new Uint8Array(512 - metadata.length),
    headerBytes(entry), data, new Uint8Array(512 - data.length), new Uint8Array(1024),
  ]));
  const listed = await run(createTarCommand(), ["-tf", "/archive.tar"], "", fs);
  assert.equal(listed.exitCode, 0, listed.stderr);
  assert.equal(listed.stdout, "a.txt\n");
  await mkdirFusePath(fs, "/dest");
  const extracted = await run(createTarCommand(), ["-xf", "/archive.tar", "-C", "/dest"], "", fs);
  assert.equal(extracted.exitCode, 0, extracted.stderr);
  assert.deepEqual(await readFuseFile(fs, "/dest/a.txt"), data);
});

for (const transform of [false, true]) for (const touch of [false, true]) test(`tar restores symlink timestamps (transform=${transform}, touch=${touch})`, async () => {
  const fs = createMemoryFuseFileSystem();
  const entry = { name: "install-sh", type: "0", linkname: "", size: 0, mode: 0o755, uid: 0, gid: 0, mtimeNs: 1700000001000000000n };
  await writeFuseFile(fs, "/archive.tar", Buffer.concat([
    headerBytes(entry),
    headerBytes({ ...entry, name: "installer", type: "2", linkname: "install-sh", mtimeNs: 1699000003000000000n }),
    new Uint8Array(1024),
  ]));
  await mkdirFusePath(fs, "/dest");
  const result = await run(createTarCommand(), ["-xf", "/archive.tar", "-C", "/dest",
    ...(transform ? ["--transform=s,install-sh,renamed,"] : []), ...(touch ? ["--touch"] : [])], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  const target = transform ? "renamed" : "install-sh";
  assert.equal(await readlinkFusePath(fs, "/dest/installer"), target);
  const link = await statFusePath(fs, "/dest/installer", { followFinal: false });
  const file = await statFusePath(fs, `/dest/${target}`, { followFinal: false });
  if (touch) {
    assert.notEqual(link.mtimeNs, 1_699_000_003_000_000_000n);
    assert.notEqual(file.mtimeNs, 1_700_000_001_000_000_000n);
  } else {
    assert.equal(link.mtimeNs, 1_699_000_003_000_000_000n);
    assert.equal(file.mtimeNs, 1_700_000_001_000_000_000n);
  }
});

for (const mutation of ["growth", "shrink", "mtime", "replacement", "none"]) test(`tar validates retained source ${mutation}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new Uint8Array([1, 2, 3]));
  let consumed = false;
  const view = new Proxy(fs, { get(target, property) {
    if (property === "read") return async () => {
      if (consumed) return new Uint8Array();
      consumed = true;
      if (mutation === "mtime") await setattrFusePath(fs, "/a", { atimeNs: 0n, mtimeNs: 1_000_000_000n });
      if (mutation === "replacement") { await writeFuseFile(fs, "/other", new Uint8Array([4, 5, 6])); await renameFusePath(fs, "/other", "/a"); }
      return new Uint8Array(mutation === "growth" ? 4 : mutation === "shrink" ? 2 : 3);
    };
    const value: unknown = Reflect.get(target, property);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const result = await run(createTarCommand(), ["-cf", "-", "a"], "", view);
  if (mutation === "none") assert.equal(result.exitCode, 0, result.stderr);
  else { assert.equal(result.exitCode, 2, result.stderr); assert.match(result.stderr, /source (?:grew|shrank|changed)/); }
});

test("file-list directories and subsequent operands retain ordering", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/one");
  await mkdirFusePath(fs, "/two");
  await writeFuseFile(fs, "/one/a", new Uint8Array([1]));
  await writeFuseFile(fs, "/two/b", new Uint8Array([2]));
  await writeFuseFile(fs, "/list", new TextEncoder().encode("a\n-C\n../two\nb\n"));
  const result = await run(createTarCommand(), ["-C", "/one", "-T", "list", "-cf", "/out.tar", "b"], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await run(createTarCommand(), ["-tf", "/out.tar"], "", fs)).stdout, "a\nb\nb\n");
});

test("tar reads WebDAV sources without retained identity", async () => {
  const fs = createWebDavFuseFileSystem({
    baseUrl: "https://example.invalid/dav/",
    fetch: async (url, init) => {
      const directory = new URL(url).pathname === "/dav/";
      if (init.method === "GET") return new Response("hello");
      assert.equal(init.method, "PROPFIND");
      return new Response('<d:multistatus xmlns:d="DAV:"><d:response><d:href>'
        + (directory ? "/dav/" : "/dav/hello.txt")
        + '</d:href><d:propstat><d:prop><d:resourcetype>'
        + (directory ? "<d:collection/>" : "")
        + '</d:resourcetype><d:getcontentlength>' + (directory ? 0 : 5)
        + '</d:getcontentlength><d:getlastmodified>Wed, 26 Aug 2026 12:00:00 GMT</d:getlastmodified>'
        + '</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>', { status: 207 });
    },
  });
  const result = await run(createTarCommand(), ["-cf", "-", "hello.txt"], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.includes("hello"));
});

async function run(command: CommandDefinition, args: string[], input = "", fs: FuseFileSystem = createMemoryFuseFileSystem(), env: Record<string, string> = {}) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: command.name, args: values.args, argumentValues: values, cwd: "/", env,
    fs, stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  return { ...result, stdout, stderr };
}

for (const destination of ["-", "/new.tar"]) test(`tar creates ${destination} from S3 sources`, async () => {
  const fs = createS3FuseFileSystem({ bucket: "test", transport: createS3Transport(new MockS3Client({ buckets: ["test"] }), { conditionalPut: true, streamingRead: true }) });
  await writeFuseFile(fs, "/hello.txt", new TextEncoder().encode("hello"));
  const result = await run(createTarCommand(), ["-cf", destination, "hello.txt"], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  if (destination !== "-") {
    const extracted = await run(createTarCommand(), ["-xOf", destination], "", fs);
    assert.equal(extracted.exitCode, 0, extracted.stderr);
    assert.equal(extracted.stdout, "hello");
  } else assert.ok(result.stdout.includes("hello"));
});

test("standalone tar works with only portable filesystem and command contracts", async () => {
  assert.equal(createTarCommand().name, "tar");
  assert.ok(createTarCommands().some(command => command.name === "tar"));
  assert.equal(tarCommands().name, "tar-commands");
  const result = await run(createTarCommand(), ["--help"], "");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.length > 0);
});

test("exclude patterns normalize directory slashes and leading dot components", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/node_modules/pkg", { recursive: true });
  await writeFuseFile(fs, "/work/node_modules/pkg/index.js", new Uint8Array([1]));
  await writeFuseFile(fs, "/work/app.js", new Uint8Array([2]));
  const created = await run(createTarCommand(), ["--exclude=node_modules/", "--exclude=././app.js", "-C", "/work", "-cf", "/out.tar", "."], "", fs);
  assert.equal(created.exitCode, 0, created.stderr);
  const listed = await run(createTarCommand(), ["-tf", "/out.tar"], "", fs);
  assert.equal(listed.stdout, "./\n");
});

for (const listFlag of ["-T", "--files-from"]) {
  for (const mode of ["--null", "--verbatim-files-from"]) {
    for (const stdin of [false, true]) test(`${listFlag} respects -C and trailing ${mode} (${stdin ? "stdin" : "file"})`, async () => {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/sub");
      await writeFuseFile(fs, "/sub/-literal", new Uint8Array([42]));
      const list = `-literal${mode === "--null" ? "\0" : "\n"}`;
      await writeFuseFile(fs, "/list", new TextEncoder().encode(list));
      const created = await run(createTarCommand(), ["-C", "/sub", listFlag, stdin ? "-" : "list", "-cf", "/out.tar", mode], stdin ? list : "", fs);
      assert.equal(created.exitCode, 0, created.stderr);
      const listed = await run(createTarCommand(), ["-tf", "/out.tar"], "", fs);
      assert.equal(listed.stdout, "-literal\n");
    });
  }
}

for (const timing of ["open", "read"] as const) for (const mutation of ["version", "identity", "none"] as const) {
  test(`tar retained sources honor ${mutation} during ${timing}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/a", new TextEncoder().encode("old"));
      let mutated = false, opened = 0, closed = 0;
    const replace = async () => {
      if (mutation === "none" || mutated) return;
      mutated = true;
      if (mutation === "version") await setattrFusePath(fs, "/a", { atimeNs: 0n, mtimeNs: 1_000_000_000n });
      else { await writeFuseFile(fs, "/replacement", new TextEncoder().encode("new")); await renameFusePath(fs, "/replacement", "/a"); }
    };
    const view = new Proxy(fs, { get(target, property) {
      if (property === "open") return async (...args: Parameters<FuseFileSystem["open"]>) => {
        opened++;
        if (timing === "open") await replace();
        return fs.open(...args);
      };
      if (property === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => {
        if (timing === "read") await replace();
        return fs.read(...args);
      };
      if (property === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => { closed++; return fs.release(...args); };
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const result = await run(createTarCommand(), ["-cf", "/out.tar", "a"], "", view);
    assert.equal(result.exitCode, mutation === "none" ? 0 : 2, result.stderr);
    if (mutation !== "none") assert.match(result.stderr, /source changed while archiving/);
    assert.equal(opened, 1);
    assert.equal(closed, 1);
  });
}

for (const aliases of [true, false]) test(`tar groups retained inode hardlinks: aliases=${aliases}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new TextEncoder().encode("one"));
  if (aliases) await linkFusePath(fs, "/a", "/b");
  else await writeFuseFile(fs, "/b", new TextEncoder().encode("two"));
  const created = await run(createTarCommand(), ["-cf", "/archive.tar", "a", "b"], "", fs);
  assert.equal(created.exitCode, 0, created.stderr);
  await mkdirFusePath(fs, "/out");
  const extracted = await run(createTarCommand(), ["-C", "/out", "-xf", "/archive.tar"], "", fs);
  assert.equal(extracted.exitCode, 0, extracted.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out/a")), "one");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out/b")), aliases ? "one" : "two");
  assert.equal((await statFusePath(fs, "/out/a")).ino === (await statFusePath(fs, "/out/b")).ino, aliases);
});

for (const mode of ["c", "r", "u"]) test(`tar ${mode} applies exclusions positionally and transforms source names`, async () => {
  const fs = createMemoryFuseFileSystem();
  for (const dir of ["src1", "src2"]) {
    await mkdirFusePath(fs, `/${dir}`);
    await writeFuseFile(fs, `/${dir}/a.tmp`, new TextEncoder().encode(dir));
    await writeFuseFile(fs, `/${dir}/b.txt`, new TextEncoder().encode(dir));
  }
  await writeFuseFile(fs, "/names", new TextEncoder().encode("src2\n"));
  await writeFuseFile(fs, "/empty", new Uint8Array());
  if (mode !== "c") assert.equal((await run(createTarCommand(), ["-cf", "/out.tar", "-T", "/empty"], "", fs)).exitCode, 0);
  const result = await run(createTarCommand(), [`-${mode}f`, "/out.tar", "--sort=name", "--transform=s,src,pkg,", "src1", "--exclude=*.tmp", "-T", "/names"], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await run(createTarCommand(), ["-tf", "/out.tar"], "", fs)).stdout, "pkg1/\npkg1/a.tmp\npkg1/b.txt\npkg2/\npkg2/b.txt\n");
});

for (const exclusion of [["--exclude=*.tmp"], ["--exclude", "*.tmp"], ["-X", "/excludes"], ["--exclude-from=/excludes"], ["--exclude-backups"], ["--exclude-vcs"]]) {
  for (const position of [0, 1, 2]) test(`tar scopes ${exclusion[0]} at operand position ${position}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/excludes", new TextEncoder().encode("*.tmp\n"));
    for (const dir of ["one", "two"]) {
      await mkdirFusePath(fs, `/${dir}`);
      await writeFuseFile(fs, `/${dir}/a.tmp`, new Uint8Array([1]));
      await writeFuseFile(fs, `/${dir}/b.txt`, new Uint8Array([2]));
    }
    const omitted = exclusion[0] === "--exclude-backups" ? "a~" : exclusion[0] === "--exclude-vcs" ? ".gitignore" : "a.tmp";
    if (omitted !== "a.tmp") for (const dir of ["one", "two"]) await renameFusePath(fs, `/${dir}/a.tmp`, `/${dir}/${omitted}`);
    const operands = ["one", "two"];
    operands.splice(position, 0, ...exclusion);
    const created = await run(createTarCommand(), ["-cf", "/out.tar", "--sort=name", ...operands], "", fs);
    assert.equal(created.exitCode, 0, created.stderr);
    const listed = await run(createTarCommand(), ["-tf", "/out.tar"], "", fs);
    assert.equal(listed.exitCode, 0, listed.stderr);
    assert.equal(listed.stdout, ["one", "two"].flatMap((dir, index) => [
      `${dir}/`, ...(index < position ? [`${dir}/${omitted}`] : []), `${dir}/b.txt`,
    ]).join("\n") + "\n");
  });
}

test("tar verbose listing formats default timestamps to minute precision", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new Uint8Array([1]));
  assert.equal((await run(createTarCommand(), ["-cf", "/out.tar", "--mtime=@1700000000", "a"], "", fs)).exitCode, 0);
  const result = await run(createTarCommand(), ["-tvf", "/out.tar"], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.endsWith(" 2023-11-14 22:13 a\n"), result.stdout);
});

for (const operand of ["release", "release/", "./release/"]) {
  for (const mode of ["t", "x"]) test(`tar --no-recursion selects only ${operand} in ${mode} mode`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/release/cmake", { recursive: true });
    await writeFuseFile(fs, "/release/install-sh", new TextEncoder().encode("script"));
    await writeFuseFile(fs, "/release/cmake/README.md", new TextEncoder().encode("readme"));
    await symlinkFusePath(fs, "install-sh", "/release/installer");
    const created = await run(createTarCommand(), ["-cf", "/archive.tar", "--sort=name", "release"], "", fs);
    assert.equal(created.exitCode, 0, created.stderr);
    await mkdirFusePath(fs, "/dest");
    const result = await run(createTarCommand(), [`-${mode}vf`, "/archive.tar", "-C", "/dest", "--no-recursion", operand], "", fs);
    assert.equal(result.exitCode, 0, result.stderr);
    if (mode === "t") {
      assert.equal(result.stdout.trimEnd().split("\n").length, 1, result.stdout);
      assert.ok(result.stdout.endsWith("release/\n"), result.stdout);
    } else {
      assert.equal(result.stdout, "release/\n");
      assert.deepEqual(await readFuseDirectory(fs, "/dest/release"), []);
    }
    const recursive = await run(createTarCommand(), ["-tf", "/archive.tar", "release/cmake"], "", fs);
    assert.equal(recursive.exitCode, 0, recursive.stderr);
    assert.equal(recursive.stdout, "release/cmake/\nrelease/cmake/README.md\n");
    const explicit = await run(createTarCommand(), ["-tf", "/archive.tar", "--no-recursion", "release/install-sh", "--recursion", "release/cmake"], "", fs);
    assert.equal(explicit.exitCode, 0, explicit.stderr);
    assert.equal(explicit.stdout, "release/cmake/\nrelease/cmake/README.md\nrelease/install-sh\n");
  });
}

test("tar recursion controls apply to subsequent source operands", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const dir of ["one", "two"]) {
    await mkdirFusePath(fs, `/${dir}`);
    await writeFuseFile(fs, `/${dir}/a`, new Uint8Array([1]));
  }
  const result = await run(createTarCommand(), ["-cf", "/out.tar", "--no-recursion", "one", "--recursion", "two"], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await run(createTarCommand(), ["-tf", "/out.tar"], "", fs)).stdout, "one/\ntwo/\ntwo/a\n");
});

for (const show of [false, true]) test(`tar strips short members and displays extracted names (show=${show})`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/src");
  await mkdirFusePath(fs, "/out");
  await writeFuseFile(fs, "/src/a", new TextEncoder().encode("payload"));
  assert.equal((await run(createTarCommand(), ["-cf", "/out.tar", "src"], "", fs)).exitCode, 0);
  const flags = ["--strip-components=1", ...(show ? ["--show-transformed-names"] : [])];
  const listed = await run(createTarCommand(), ["-tf", "/out.tar", ...flags], "", fs);
  assert.equal(listed.exitCode, 0, listed.stderr);
  assert.equal(listed.stdout, show ? "/\na\n" : "src/\nsrc/a\n");
  const extracted = await run(createTarCommand(), ["-xvf", "/out.tar", "-C", "/out", "--xform=s,a,b,", ...flags], "", fs);
  assert.equal(extracted.exitCode, 0, extracted.stderr);
  assert.equal(extracted.stdout, show ? "b\n" : "src/a\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out/b")), "payload");
});

for (const strip of [1, 2]) for (const show of [false, true]) for (const verbose of [false, true]) {
  test(`tar stdin listing preserves stripped members (strip=${strip}, show=${show}, verbose=${verbose})`, async () => {
    const names = ["sub/", "sub/b.txt"];
    const archive = Buffer.concat([
      ...names.map(name => headerBytes({ name, type: name.endsWith("/") ? "5" : "0", linkname: "", size: 0, mode: 0o755, uid: 0, gid: 0, mtimeNs: 0n })),
      new Uint8Array(1024),
    ]);
    const result = await run(createTarCommand(), [verbose ? "-tvf" : "-tf", "-", `--strip-components=${strip}`, ...(show ? ["--show-transformed-names"] : [])], archive.toString());
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const expected = show ? ["/", strip === 1 ? "b.txt" : ""] : names;
    if (verbose) {
      assert.equal(result.stdout.split("\n").length, 3);
      for (const [index, name] of expected.entries()) assert.ok(result.stdout.split("\n")[index]!.endsWith(` ${name}`), result.stdout);
    } else assert.equal(result.stdout, expected.join("\n") + "\n");
  });
}

test("positional exclusions share their pattern work budget", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new Uint8Array());
  await writeFuseFile(fs, "/b", new Uint8Array());
  const result = await run(createTarCommand({ limits: { maxPatternSteps: 3 } }), ["-cf", "/out.tar", "--exclude=z", "a", "b"], "", fs);
  assert.equal(result.exitCode, 2);
  assert.ok(result.stderr.includes("exclude pattern work limit exceeded"), result.stderr);
});

for (const mode of ["c", "x"]) test(`tar ${mode} rejects transformed traversal names`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new Uint8Array([1]));
  assert.equal((await run(createTarCommand(), ["-cf", "/out.tar", "a"], "", fs)).exitCode, 0);
  const result = await run(createTarCommand(), [`-${mode}f`, "/out.tar", "--transform=s,a,../escape,", "a"], "", fs);
  assert.equal(result.exitCode, 2, result.stderr);
  await assert.rejects(statFusePath(fs, "/escape"));
});

for (const selection of [[], ["-T", "/empty-list"]]) test(`tar delete preserves the archive with empty selection ${selection.join(" ")}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new TextEncoder().encode("payload\n"));
  await linkFusePath(fs, "/a", "/b");
  await writeFuseFile(fs, "/empty-list", new Uint8Array());
  const created = await run(createTarCommand(), ["-cf", "/archive.tar", "a", "b"], "", fs);
  assert.equal(created.exitCode, 0, created.stderr);
  const before = await readFuseFile(fs, "/archive.tar");
  const result = await run(createTarCommand(), ["--delete", "-f", "/archive.tar", ...selection], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  const listed = await run(createTarCommand(), ["-tf", "/archive.tar"], "", fs);
  assert.equal(listed.exitCode, 0, listed.stderr);
  assert.equal(listed.stdout, "a\nb\n");
  assert.deepEqual(await readFuseFile(fs, "/archive.tar"), before);
});

for (const mode of ["-rf", "-uf", "--delete", "-Af"]) test(`tar mutation ${mode} uses retained reads and staged publication`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new Uint8Array(256 * 1024).fill(37));
  await writeFuseFile(fs, "/b", new Uint8Array(256 * 1024).fill(42));
  assert.equal((await run(createTarCommand(), ["-cf", "/archive.tar", "a"], "", fs)).exitCode, 0);
  assert.equal((await run(createTarCommand(), ["-cf", "/other.tar", "b"], "", fs)).exitCode, 0);
  let reads = 0, writes = 0, publications = 0;
  const view = new Proxy(fs, { get(target, property) {
    if (property === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => {
      assert.ok(args[3] <= 65536); reads++;
      return fs.read(...args);
    };
    if (property === "write") return async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
      assert.ok(args[3].length <= 65536); writes++;
      return fs.write!(...args);
    };
    if (property === "publish") return async (...args: Parameters<NonNullable<FuseFileSystem["publish"]>>) => {
      publications++;
      return fs.publish!(...args);
    };
    const value: unknown = Reflect.get(target, property);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const args = mode === "--delete" ? [mode, "-f", "/archive.tar", "a"] : [mode, "/archive.tar", mode === "-Af" ? "/other.tar" : "b"];
  const result = await run(createTarCommand({ limits: { maxBufferedFileBytes: 1 } }), args, "", view);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(reads > 0);
  assert.ok(writes > 0);
  assert.equal(publications, 1);
  assert.equal((await run(createTarCommand(), ["-tf", "/archive.tar"], "", fs)).stdout, mode === "--delete" ? "" : "a\nb\n");
});

for (const flags of [["--lzma"], ["--lzip"], ["--lzop"], ["-Z"], ["-I", "xz -0 -e"], ["-I", "gzip --fast --no-name"], ["-I", "bzip2 --best --small"], ["-I", "zstd"], ["--use-compress-program=gzip"], ["-I", "gzip -9"], ["-Ibzip2"], ["--use-compress-program", "xz"]]) test(`tar compression program ${flags.join(" ")} round trips`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new TextEncoder().encode("hi\n"));
  const created = await run(createTarCommand(), [...flags, "-cf", "archive", "a"], "", fs);
  assert.equal(created.exitCode, 0, created.stderr);
  assert.equal(created.stderr, "");
  const extracted = await run(createTarCommand(), [...flags, "-xOf", "archive"], "", fs);
  assert.equal(extracted.exitCode, 0, extracted.stderr);
  assert.equal(extracted.stderr, "");
  assert.equal(extracted.stdout, "hi\n");
  if (flags.includes("gzip -9")) assert.equal((await readFuseFile(fs, "/archive"))[8], 2);
});

for (const flags of [["-I"], ["--use-compress-program"], ["-I", ""], ["-I", "unknown"], ["-I", "gzip --unknown"], ["-I", "gzip -0"], ["-I", "gzip -9 extra"], ["-z", "-I", "xz"]]) test(`tar rejects invalid compression program ${JSON.stringify(flags)}`, async () => {
  const result = await run(createTarCommand(), ["-cf", "archive", "a", ...flags]);
  assert.equal(result.exitCode, 2);
  assert.ok(!result.stderr.includes("Cannot stat"), result.stderr);
});

for (const [env, date, expected] of [
  [{}, "2020-01-02 03:04:05", "2020-01-02T03:04:05Z"],
  [{ TZ: "UTC" }, "2020-01-02 03:04:05", "2020-01-02T03:04:05Z"],
  [{ TZ: "America/New_York" }, "2020-01-02 03:04:05", "2020-01-02T08:04:05Z"],
  [{ TZ: "America/New_York" }, "2020-07-02 03:04:05", "2020-07-02T07:04:05Z"],
  [{ TZ: "America/New_York" }, "2020-01-02T03:04:05+02:00", "2020-01-02T01:04:05Z"],
  [{ TZ: "America/New_York" }, "Thu, 02 Jan 2020 03:04:05 GMT", "2020-01-02T03:04:05Z"],
  [{ TZ: "America/New_York" }, "@1577934245", "2020-01-02T03:04:05Z"],
] as const) test(`tar mtime ${date} uses shell TZ ${env.TZ ?? "default"}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new TextEncoder().encode("hi\n"));
  assert.deepEqual(await run(createTarCommand(), ["cf", "t.tar", `--mtime=${date}`, "a"], "", fs, env),
    { exitCode: 0, stdout: "", stderr: "" });
  const listed = await run(createTarCommand(), ["tvf", "t.tar", "--utc"], "", fs, env);
  assert.equal(listed.exitCode, 0);
  assert.equal(listed.stderr, "");
  assert.equal(listed.stdout.trim().split(" ").filter(Boolean).slice(3, 5).join(" "), expected.slice(0, 16).split("T").join(" "));
  await mkdirFusePath(fs, "/extracted");
  assert.equal((await run(createTarCommand(), ["xf", "t.tar", "-C", "/extracted"], "", fs, env)).exitCode, 0);
  assert.equal((await statFusePath(fs, "/extracted/a")).mtimeNs, BigInt(Date.parse(expected)) * 1_000_000n);
});

for (const date of ["", " ", "@", "not-a-date"]) test(`tar rejects invalid mtime ${JSON.stringify(date)}`, async () => {
  const result = await run(createTarCommand(), ["cf", "t.tar", `--mtime=${date}`, "a"]);
  assert.equal(result.exitCode, 2);
  assert.ok(result.stderr.includes("invalid mtime:"));
});

for (const [flags, expected] of [[[], 0o755], [["-p"], 0o6755], [["--no-same-permissions"], 0o755]] as const) test(`tar restores permissions ${flags}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/archive", Buffer.concat([headerBytes({ name: "file", type: "0", linkname: "", size: 0, mode: 0o6755, uid: 0, gid: 0, mtimeNs: 0n }), new Uint8Array(1024)]));
    assert.deepEqual(await run(createTarCommand(), ["xf", "archive", ...flags], "", fs), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal((await statFusePath(fs, "/file")).mode! & 0o7777, expected);
  } finally { await fs.destroy(); }
});

for (const owner of ["alice", "a".repeat(40), "élise"]) test(`tar supports owner ${owner} and symbolic creation modes`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/file", new Uint8Array());
    assert.deepEqual(await run(createTarCommand(), ["cf", "archive", "--format=pax", `--owner=${owner}:123`, "--group=staff:456", "--mode=u=rw,go=r", "file"], "", fs), { exitCode: 0, stdout: "", stderr: "" });
    const listed = await run(createTarCommand(), ["tvf", "archive"], "", fs);
    assert.equal(listed.exitCode, 0, listed.stderr);
    assert.ok(listed.stdout.startsWith(`-rw-r--r-- ${owner}/staff `), listed.stdout);
    const numeric = await run(createTarCommand(), ["tvf", "archive", "--numeric-owner"], "", fs);
    assert.ok(numeric.stdout.startsWith("-rw-r--r-- 123/456 "), numeric.stdout);
  } finally { await fs.destroy(); }
});

test("tar --same-owner retains matching ownership without requiring chown", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/archive", Buffer.concat([headerBytes({ name: "file", type: "0", linkname: "", size: 0, mode: 0o644, uid: 0, gid: 0, mtimeNs: 0n }), new Uint8Array(1024)]));
    assert.deepEqual(await run(createTarCommand(), ["xf", "archive", "--same-owner"], "", fs), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal((await statFusePath(fs, "/file")).mode! & 0o7777, 0o644);
  } finally { await fs.destroy(); }
});

for (const keyword of ["SCHILY.acl.access", "SCHILY.xattr.user.test", "LIBARCHIVE.xattr.user.test"]) test(`tar refuses unsupported restoration metadata ${keyword}`, () => {
  assert.throws(() => parsePax(paxRecord(keyword, "value")), /unsupported PAX keyword/);
});

test("tar retains PAX owner names and honors local deletion", () => {
  const header = parseHeader(headerBytes({ name: "file", type: "0", linkname: "", size: 0, mode: 0o644, uid: 12, gid: 34, mtimeNs: 0n }));
  const global = new Map([["uname", "global"], ["gname", "staff"]]);
  assert.equal(applyPax(header, global, new Map([["uname", "local"]])).uname, "local");
  assert.equal(applyPax(header, global, new Map([["uname", ""]])).uname, "");
  assert.equal(applyPax(header, global, new Map()).gname, "staff");
});

for (const sameOwner of [false, true]) test(`tar ownership restoration respects backend support (${sameOwner})`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/archive", Buffer.concat([headerBytes({ name: "file", type: "0", linkname: "", size: 0, mode: 0o644, uid: 123, gid: 456, mtimeNs: 0n }), new Uint8Array(1024)]));
    const result = await run(createTarCommand(), ["xf", "archive", sameOwner ? "--same-owner" : "--no-same-owner"], "", fs);
    assert.equal(result.exitCode, sameOwner ? 2 : 0, result.stderr);
    if (sameOwner) assert.match(result.stderr, /ENOTSUP|not supported/);
    const stat = await statFusePath(fs, "/file");
    assert.equal(stat.uid, 0);
    assert.equal(stat.gid, 0);
  } finally { await fs.destroy(); }
});

for (const type of ["0", "5", "2"]) test(`tar restores ownership through guarded metadata for type ${type}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/archive", Buffer.concat([headerBytes({ name: "member", type, linkname: type === "2" ? "target" : "", size: 0, mode: 0o755, uid: 123, gid: 456, mtimeNs: 0n }), new Uint8Array(1024)]));
    const setattr = fs.setattr!.bind(fs);
    const owners: number[][] = [];
    fs.setattr = async (ino, changes, fh, options) => {
      const { uid, gid, ...rest } = changes;
      if (uid !== undefined || gid !== undefined) {
        assert.ok(options?.expected);
        assert.equal(options.ancestors?.at(-1)?.ino, ino);
        owners.push([uid!, gid!]);
      }
      return setattr(ino, rest, fh, options);
    };
    assert.deepEqual(await run(createTarCommand(), ["xf", "archive", "--same-owner"], "", fs), { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(owners, [[123, 456]]);
  } finally { await fs.destroy(); }
});
