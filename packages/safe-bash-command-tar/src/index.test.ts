import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { deflateSync, gzipSync } from "node:zlib";
import { createMemoryFileSystem, S3FileSystem, MockS3Client, createS3Transport, WebDavFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandDefinition, type FileSystem, type FileStat } from "safe-bash-contracts";
import { createTarCommand, createTarCommands, tarCommands, evalSyncTar } from "./index.js";
import { headerBytes, paxRecord, parseHeader } from "./format.js";

test("synchronous tar preserves gzip members, zlib compatibility, and checksum refusal", () => {
  const body = Buffer.from("archive member\n".repeat(5000));
  const archive = Buffer.concat([
    headerBytes({name: "file", type: "0", linkname: "", size: body.length, mode: 0o644, uid: 0, gid: 0, mtime: 0}),
    body, Buffer.alloc((512 - body.length % 512) % 512 + 1024),
  ]);
  for (const encoded of [gzipSync(archive), deflateSync(archive), Buffer.concat([gzipSync(archive.subarray(0, 1000)), gzipSync(archive.subarray(1000))])]) {
    assert.equal(evalSyncTar(encoded, ["-xzOf", "-"]), body.toString());
    assert.equal(evalSyncTar(encoded, ["-tzf", "-"]), "file\n");
  }
  const damaged = gzipSync(archive);
  damaged[damaged.length - 8]! ^= 1;
  assert.equal(evalSyncTar(damaged, ["-xzOf", "-"]), undefined);
});

test("tar excludes VCS metadata and backup files from a source tree", async () => {
  const fs = createMemoryFileSystem();
  for (const dir of ["/s/.git", "/s/src"]) await fs.mkdir(dir, { recursive: true });
  for (const name of [".gitignore", ".git/c", "src/f", "x~", ".#lock", "#autosave#"]) await fs.writeFile(`/s/${name}`, new Uint8Array());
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
  const fs = createMemoryFileSystem();
  await fs.mkdir("/s/sub", { recursive: true });
  await fs.mkdir("/other");
  await fs.writeFile(`/s/${file}`, new TextEncoder().encode(contents));
  for (const name of [...excluded, ...retained]) await fs.writeFile(`/s/${name}`, new Uint8Array());
  await fs.writeFile("/other/a.log", new Uint8Array());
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
  const fs = createMemoryFileSystem();
  await fs.mkdir("/s/build", { recursive: true });
  await fs.writeFile("/s/build/output", new Uint8Array());
  await fs.writeFile("/s/.hgignore", new TextEncoder().encode("syntax: glob\nbuild/\n"));
  const result = await run(createTarCommand(), ["cf", "t.tar", "--exclude-vcs-ignores", "s"], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await run(createTarCommand(), ["tf", "t.tar"], "", fs)).stdout, "s/\ns/.hgignore\n");
});

test("tar reads nested ignore files even when excluding VCS metadata", async () => {
  const fs = createMemoryFileSystem();
  await fs.mkdir("/s/sub", { recursive: true });
  await fs.mkdir("/s/other");
  await fs.writeFile("/s/sub/.gitignore", new TextEncoder().encode("hidden\n"));
  for (const name of ["sub/hidden", "sub/keep", "other/hidden"]) await fs.writeFile(`/s/${name}`, new Uint8Array());
  const result = await run(createTarCommand(), ["cf", "t.tar", "--sort=name", "--exclude-vcs", "--exclude-vcs-ignores", "s"], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await run(createTarCommand(), ["tf", "t.tar"], "", fs)).stdout, "s/\ns/other/\ns/other/hidden\ns/sub/\ns/sub/keep\n");
});

for (const [limits, contents, diagnostic] of [
  [{ maxFilesFromBytes: 4 }, "abc\n", "VCS ignore file byte limit"],
  [{ maxMembers: 8 }, "a\nb\nc\nd\ne\n", "exclude pattern limit"],
  [{ maxPatternSteps: 2 }, "*.log\n", "exclude pattern work limit"],
] as const) test(`tar bounds VCS ignores: ${diagnostic}`, async () => {
  const fs = createMemoryFileSystem();
  await fs.mkdir("/s/sub", { recursive: true });
  for (const dir of ["/s", "/s/sub"]) await fs.writeFile(`${dir}/.gitignore`, new TextEncoder().encode(contents));
  const result = await run(createTarCommand({ limits }), ["cf", "t.tar", "--exclude-vcs-ignores", "s"], "", fs);
  assert.equal(result.exitCode, 2);
  assert.ok(result.stderr.includes(diagnostic), result.stderr);
  await assert.rejects(fs.stat("/t.tar"));
});

for (const trailing of ["junk", "padding", "archive"] as const) {
  for (const mode of ["tf", "xOf"]) test(`tar ${mode} ignores trailing ${trailing} after the end marker`, async () => {
    const fs = createMemoryFileSystem();
    await fs.writeFile("/a", new TextEncoder().encode("hi\n"));
    const created = await run(createTarCommand(), ["cf", "t.tar", "a"], "", fs);
    assert.equal(created.exitCode, 0, created.stderr);
    const archive = await fs.readFile("/t.tar");
    const suffix = trailing === "archive" ? archive
      : trailing === "padding" ? new Uint8Array(3) : new TextEncoder().encode("junk");
    await fs.writeFile("/t.tar", Buffer.concat([archive, suffix]));
    const result = await run(createTarCommand(), [mode, "t.tar"], "", fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, mode === "tf" ? "a\n" : "hi\n");
  });
}

for (const members of [["a", "nope"], ["nope", "a"], ["nope"]]) test(`tar --ignore-failed-read warns and succeeds: ${members.join(" ")}`, async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/a", new TextEncoder().encode("hi\n"));
  const created = await run(createTarCommand(), ["cf", "t.tar", "--ignore-failed-read", ...members], "", fs);
  assert.deepEqual(created, { exitCode: 0, stdout: "", stderr: "tar: nope: Warning: Cannot stat: No such file or directory\n" });
  const listed = await run(createTarCommand(), ["tf", "t.tar"], "", fs);
  assert.deepEqual(listed, { exitCode: 0, stdout: members.includes("a") ? "a\n" : "", stderr: "" });
  if (members.includes("a")) {
    assert.deepEqual(await run(createTarCommand(), ["xOf", "t.tar", "a"], "", fs), { exitCode: 0, stdout: "hi\n", stderr: "" });
  }
});

for (const members of [["f", "nope"], ["nope", "f"], ["nope"]]) test(`tar publishes valid members despite missing inputs: ${members.join(" ")}`, async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/f", new TextEncoder().encode("1\n"));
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
  const fs = createMemoryFileSystem();
  await fs.mkdir("/archives");
  await fs.mkdir("/out");
  await fs.writeFile("/a", Buffer.from("hi\n"));
  const created = await run(createTarCommand(), ["cf", `/archives/${archive}`, "a"], "", fs);
  assert.equal(created.exitCode, 0, created.stderr);
  await fs.rm("/a");
  const extracted = await run(createTarCommand(), ["xf", `/archives/${archive}`, "-C", "/out", flag, "a"], "", fs);
  assert.deepEqual(extracted, { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(new TextDecoder().decode(await fs.readFile(`/out/${destination ? destination + "/" : ""}a`)), "hi\n");
});

for (const archive of ["-", "unknown", ".tar"]) test(`tar requires an explicit top-level directory for ${archive}`, async () => {
  const result = await run(createTarCommand(), ["xf", archive, "--one-top-level"]);
  assert.equal(result.exitCode, 2);
  assert.ok(result.stderr.includes("Cannot deduce top-level directory name"), result.stderr);
});

test("tar extracts stdin into an explicit top-level directory", async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/a", Buffer.from("hi\n"));
  const created = await run(createTarCommand(), ["cf", "-", "a"], "", fs);
  assert.equal(created.exitCode, 0, created.stderr);
  const result = await run(createTarCommand(), ["xf", "-", "--one-top-level=top"], created.stdout, fs);
  assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(new TextDecoder().decode(await fs.readFile("/top/a")), "hi\n");
});

test("tar keeps existing top-level prefixes and relocates hardlinks", async () => {
  const fs = createMemoryFileSystem();
  await fs.mkdir("/top");
  await fs.mkdir("/out");
  await fs.writeFile("/top/a", Buffer.from("hi\n"));
  await fs.link!("/top/a", "/top/b");
  await fs.symlink!("a", "/top/link");
  const created = await run(createTarCommand(), ["cf", "pkg.tar", "top/a", "top/b", "top/link"], "", fs);
  assert.equal(created.exitCode, 0, created.stderr);
  const result = await run(createTarCommand(), ["xf", "pkg.tar", "-C", "/out", "--one-top-level=top"], "", fs);
  assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(new TextDecoder().decode(await fs.readFile("/out/top/b")), "hi\n");
  assert.equal(await fs.readlink!("/out/top/link"), "a");
  assert.equal((await fs.stat("/out/top/a")).ino, (await fs.stat("/out/top/b")).ino);
});

for (const kind of ["file", "symlink"]) test(`tar refuses a ${kind} as the top-level directory`, async () => {
  const fs = createMemoryFileSystem();
  await fs.mkdir("/out");
  await fs.mkdir("/outside");
  await fs.writeFile("/a", Buffer.from("hi\n"));
  assert.equal((await run(createTarCommand(), ["cf", "pkg.tar", "a"], "", fs)).exitCode, 0);
  if (kind === "file") await fs.writeFile("/out/top", Buffer.from("keep"));
  else await fs.symlink!("/outside", "/out/top");
  const result = await run(createTarCommand(), ["xf", "pkg.tar", "-C", "/out", "--one-top-level=top"], "", fs);
  assert.equal(result.exitCode, 2);
  assert.deepEqual(await fs.readdir("/outside"), []);
  if (kind === "file") assert.equal(new TextDecoder().decode(await fs.readFile("/out/top")), "keep");
  else assert.equal(await fs.readlink!("/out/top"), "/outside");
});

test("tar displays top-level names after transforms and stripping", async () => {
  const fs = createMemoryFileSystem();
  await fs.mkdir("/source");
  await fs.mkdir("/out");
  await fs.writeFile("/source/a", Buffer.from("hi\n"));
  assert.equal((await run(createTarCommand(), ["cf", "pkg.tar", "source/a"], "", fs)).exitCode, 0);
  const result = await run(createTarCommand(), ["xvf", "pkg.tar", "-C", "/out", "--one-top-level=top",
    "--strip-components=1", "--transform=s,a,b,", "--show-transformed-names"], "", fs);
  assert.deepEqual(result, { exitCode: 0, stdout: "top/b\n", stderr: "" });
  assert.equal(new TextDecoder().decode(await fs.readFile("/out/top/b")), "hi\n");
});

test("tar refuses links escaping the selected top-level directory", async () => {
  const fs = createMemoryFileSystem();
  await fs.mkdir("/out");
  await fs.writeFile("/out/a", Buffer.from("keep"));
  await fs.symlink!("../a", "/link");
  assert.equal((await run(createTarCommand(), ["cf", "pkg.tar", "link"], "", fs)).exitCode, 0);
  const result = await run(createTarCommand(), ["xf", "pkg.tar", "-C", "/out", "--one-top-level=top"], "", fs);
  assert.equal(result.exitCode, 2);
  assert.ok(result.stderr.includes("symlink target escapes extraction root"), result.stderr);
  assert.equal(new TextDecoder().decode(await fs.readFile("/out/a")), "keep");
  await assert.rejects(fs.lstat("/out/top/link"), { code: "ENOENT" });
});

test("tar lists and extracts the legacy Opus release archive", async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/archive.tar.gz", await readFile(new URL("../../media-codecs/vendor/sources/opus-1.5.2.tar.gz", import.meta.url)));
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
  const header = headerBytes({ name: "file", type: "0", linkname: "", size: 0, mode: 0o644, uid: 0, gid: 0, mtime: 0 });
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
  const fs = createMemoryFileSystem();
  const metadata = paxRecord("vendor.meta", "hello");
  const data = new TextEncoder().encode("one\n");
  const entry = { name: "a.txt", type: "0", linkname: "", size: data.length, mode: 0o644, uid: 0, gid: 0, mtime: 0 };
  await fs.writeFile("/archive.tar", Buffer.concat([
    headerBytes({ ...entry, name: "PaxHeader", type, size: metadata.length }),
    metadata, new Uint8Array(512 - metadata.length),
    headerBytes(entry), data, new Uint8Array(512 - data.length), new Uint8Array(1024),
  ]));
  const listed = await run(createTarCommand(), ["-tf", "/archive.tar"], "", fs);
  assert.equal(listed.exitCode, 0, listed.stderr);
  assert.equal(listed.stdout, "a.txt\n");
  await fs.mkdir("/dest");
  const extracted = await run(createTarCommand(), ["-xf", "/archive.tar", "-C", "/dest"], "", fs);
  assert.equal(extracted.exitCode, 0, extracted.stderr);
  assert.deepEqual(await fs.readFile("/dest/a.txt"), data);
});

for (const transform of [false, true]) for (const touch of [false, true]) test(`tar restores symlink timestamps (transform=${transform}, touch=${touch})`, async () => {
  const fs = createMemoryFileSystem();
  const entry = { name: "install-sh", type: "0", linkname: "", size: 0, mode: 0o755, uid: 0, gid: 0, mtime: 1700000001 };
  await fs.writeFile("/archive.tar", Buffer.concat([
    headerBytes(entry),
    headerBytes({ ...entry, name: "installer", type: "2", linkname: "install-sh", mtime: 1699000003 }),
    new Uint8Array(1024),
  ]));
  await fs.mkdir("/dest");
  const result = await run(createTarCommand(), ["-xf", "/archive.tar", "-C", "/dest",
    ...(transform ? ["--transform=s,install-sh,renamed,"] : []), ...(touch ? ["--touch"] : [])], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  const target = transform ? "renamed" : "install-sh";
  assert.equal(await fs.readlink!("/dest/installer"), target);
  const link = await fs.lstat("/dest/installer");
  const file = await fs.lstat(`/dest/${target}`);
  if (touch) {
    assert.notEqual(link.mtimeMs, 1699000003000);
    assert.notEqual(file.mtimeMs, 1700000001000);
  } else {
    assert.equal(link.mtimeMs, 1699000003000);
    assert.equal(file.mtimeMs, 1700000001000);
  }
});

for (const mutation of ["growth", "shrink", "mtime", "canonical", "opaque-version", "none"]) test(`tar validates fallback source ${mutation}`, async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/a", new Uint8Array([1, 2, 3]));
  let consumed = false;
  const view = new Proxy(fs, { get(target, property) {
    if (property === "openReadFile") return undefined;
    if (property === "lstat" && mutation === "opaque-version") return async (path: string) => ({
      ...await fs.lstat(path), opaqueVersion: consumed ? "new" : "old",
    });
    if (property === "realpath") return async (path: string) => consumed && mutation === "canonical" ? "/other" : fs.realpath(path);
    if (property === "readStream") return () => (async function* () {
      yield new Uint8Array(mutation === "growth" ? 4 : mutation === "shrink" ? 2 : 3);
      consumed = true;
      if (mutation === "mtime") await fs.utimes!("/a", 0, 1000);
    })();
    const value: unknown = Reflect.get(target, property);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const result = await run(createTarCommand(), ["-cf", "-", "a"], "", view);
  if (mutation === "none") assert.equal(result.exitCode, 0, result.stderr);
  else {
    assert.equal(result.exitCode, 2, result.stderr);
    assert.match(result.stderr, /source (?:grew|shrank|changed)/);
  }
});

test("file-list directories and subsequent operands retain ordering", async () => {
  const fs = createMemoryFileSystem();
  await fs.mkdir("/one");
  await fs.mkdir("/two");
  await fs.writeFile("/one/a", new Uint8Array([1]));
  await fs.writeFile("/two/b", new Uint8Array([2]));
  await fs.writeFile("/one/list", new TextEncoder().encode("a\n-C\n../two\nb\n"));
  const result = await run(createTarCommand(), ["-C", "/one", "-T", "list", "-cf", "/out.tar", "b"], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await run(createTarCommand(), ["-tf", "/out.tar"], "", fs)).stdout, "a\nb\nb\n");
});

test("tar reads WebDAV sources without retained identity", async () => {
  const fs = new WebDavFileSystem({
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

async function run(command: CommandDefinition, args: string[], input = "", fs: FileSystem = createMemoryFileSystem(), env: Record<string, string> = {}) {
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
  const fs = new S3FileSystem({ bucket: "test", transport: createS3Transport(new MockS3Client({ buckets: ["test"] }), { conditionalPut: true, streamingRead: true }) });
  await fs.writeFile("/hello.txt", new TextEncoder().encode("hello"));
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
  const fs = createMemoryFileSystem();
  await fs.mkdir("/work/node_modules/pkg", { recursive: true });
  await fs.writeFile("/work/node_modules/pkg/index.js", new Uint8Array([1]));
  await fs.writeFile("/work/app.js", new Uint8Array([2]));
  const created = await run(createTarCommand(), ["--exclude=node_modules/", "--exclude=././app.js", "-C", "/work", "-cf", "/out.tar", "."], "", fs);
  assert.equal(created.exitCode, 0, created.stderr);
  const listed = await run(createTarCommand(), ["-tf", "/out.tar"], "", fs);
  assert.equal(listed.stdout, "./\n");
});

for (const listFlag of ["-T", "--files-from"]) {
  for (const mode of ["--null", "--verbatim-files-from"]) {
    for (const stdin of [false, true]) test(`${listFlag} respects -C and trailing ${mode} (${stdin ? "stdin" : "file"})`, async () => {
      const fs = createMemoryFileSystem();
      await fs.mkdir("/sub");
      await fs.writeFile("/sub/-literal", new Uint8Array([42]));
      const list = `-literal${mode === "--null" ? "\0" : "\n"}`;
      await fs.writeFile("/sub/list", new TextEncoder().encode(list));
      const created = await run(createTarCommand(), ["-C", "/sub", listFlag, stdin ? "-" : "list", "-cf", "/out.tar", mode], stdin ? list : "", fs);
      assert.equal(created.exitCode, 0, created.stderr);
      const listed = await run(createTarCommand(), ["-tf", "/out.tar"], "", fs);
      assert.equal(listed.stdout, "-literal\n");
    });
  }
}

for (const timing of ["open", "read"] as const) for (const numeric of [true, false]) for (const mutation of ["version", "identity", "none"] as const) {
  test(`tar retained sources honor ${numeric ? "numeric and opaque" : "opaque-only"} ${mutation} during ${timing}`, async () => {
    const fs = createMemoryFileSystem();
    await fs.writeFile("/a", new TextEncoder().encode("old"));
    const scope = {};
    let generation = 1;
    let opened = 0;
    let closed = 0;
    const snapshot = (stat: FileStat, revision: number): FileStat => {
      const { dev: ignoredDev, ino: ignoredIno, revision: ignoredRevision, ...rest } = stat;
      return { ...rest, identityScope: scope, ...(numeric ? { dev: 0, ino: 1 } : {}),
        opaqueIdentity: mutation === "identity" ? `object:${revision}` : "object:a",
        opaqueVersion: mutation === "identity" ? "stable" : `version:${revision}`,
        mtimeMs: 0, ctimeMs: 0 };
    };
    const replace = async () => {
      if (mutation === "none" || generation !== 1) return;
      await fs.writeFile("/replacement", new TextEncoder().encode("new"));
      await fs.rename("/replacement", "/a");
      generation++;
    };
    const view = new Proxy(fs, { get(target, property) {
      if (property === "lstat") return async (path: string) => {
        const stat = await fs.lstat(path);
        return path === "/a" ? snapshot(stat, generation) : stat;
      };
      if (property === "openReadFile") return async (path: string) => {
        opened++;
        if (timing === "open") await replace();
        const handle = await fs.openReadFile!(path);
        const retained = snapshot(await handle.stat(), generation);
        return { ...handle, stat: async () => retained,
          read: async (offset: number, length: number) => {
            if (timing === "read") await replace();
            return handle.read(offset, length);
          }, close: async () => { closed++; await handle.close(); } };
      };
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const old = await fs.openReadFile!("/a");
    try {
      const result = await run(createTarCommand(), ["-cf", "/out.tar", "a"], "", view);
      // Numeric identity takes precedence over opaque identity in the shared contract.
      const changed = mutation === "version" || mutation === "identity" && !numeric;
      assert.equal(result.exitCode, changed ? 2 : 0, result.stderr);
      if (changed) {
        assert.match(result.stderr, /source changed while archiving/);
      }
      assert.equal(opened, 1);
      assert.equal(closed, 1);
      assert.equal(new TextDecoder().decode(await old.read(0, 3)), "old");
    } finally { await old.close(); }
  });
}

for (const aliases of [true, false]) test(`tar groups opaque hardlinks: aliases=${aliases}`, async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/a", new TextEncoder().encode("one"));
  if (aliases) await fs.link!("/a", "/b");
  else await fs.writeFile("/b", new TextEncoder().encode("two"));
  const opaque = (stat: FileStat): FileStat => {
    const { dev: ignoredDev, ino, ...rest } = stat;
    return { ...rest, opaqueIdentity: `object:${ino}` };
  };
  const view = new Proxy(fs, { get(target, property) {
    if (property === "lstat") return async (path: string) => opaque(await fs.lstat(path));
    if (property === "openReadFile") return async (path: string) => {
      const handle = await fs.openReadFile!(path);
      return { ...handle, stat: async () => opaque(await handle.stat()) };
    };
    const value: unknown = Reflect.get(target, property);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const created = await run(createTarCommand(), ["-cf", "/archive.tar", "a", "b"], "", view);
  assert.equal(created.exitCode, 0, created.stderr);
  await fs.mkdir("/out");
  const extracted = await run(createTarCommand(), ["-C", "/out", "-xf", "/archive.tar"], "", fs);
  assert.equal(extracted.exitCode, 0, extracted.stderr);
  assert.equal(new TextDecoder().decode(await fs.readFile("/out/a")), "one");
  assert.equal(new TextDecoder().decode(await fs.readFile("/out/b")), aliases ? "one" : "two");
  assert.equal((await fs.stat("/out/a")).ino === (await fs.stat("/out/b")).ino, aliases);
});

for (const mode of ["c", "r", "u"]) test(`tar ${mode} applies exclusions positionally and transforms source names`, async () => {
  const fs = createMemoryFileSystem();
  for (const dir of ["src1", "src2"]) {
    await fs.mkdir(`/${dir}`);
    await fs.writeFile(`/${dir}/a.tmp`, new TextEncoder().encode(dir));
    await fs.writeFile(`/${dir}/b.txt`, new TextEncoder().encode(dir));
  }
  await fs.writeFile("/names", new TextEncoder().encode("src2\n"));
  await fs.writeFile("/empty", new Uint8Array());
  if (mode !== "c") assert.equal((await run(createTarCommand(), ["-cf", "/out.tar", "-T", "/empty"], "", fs)).exitCode, 0);
  const result = await run(createTarCommand(), [`-${mode}f`, "/out.tar", "--sort=name", "--transform=s,src,pkg,", "src1", "--exclude=*.tmp", "-T", "/names"], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await run(createTarCommand(), ["-tf", "/out.tar"], "", fs)).stdout, "pkg1/\npkg1/a.tmp\npkg1/b.txt\npkg2/\npkg2/b.txt\n");
});

for (const exclusion of [["--exclude=*.tmp"], ["--exclude", "*.tmp"], ["-X", "/excludes"], ["--exclude-from=/excludes"], ["--exclude-backups"], ["--exclude-vcs"]]) {
  for (const position of [0, 1, 2]) test(`tar scopes ${exclusion[0]} at operand position ${position}`, async () => {
    const fs = createMemoryFileSystem();
    await fs.writeFile("/excludes", new TextEncoder().encode("*.tmp\n"));
    for (const dir of ["one", "two"]) {
      await fs.mkdir(`/${dir}`);
      await fs.writeFile(`/${dir}/a.tmp`, new Uint8Array([1]));
      await fs.writeFile(`/${dir}/b.txt`, new Uint8Array([2]));
    }
    const omitted = exclusion[0] === "--exclude-backups" ? "a~" : exclusion[0] === "--exclude-vcs" ? ".gitignore" : "a.tmp";
    if (omitted !== "a.tmp") for (const dir of ["one", "two"]) await fs.rename(`/${dir}/a.tmp`, `/${dir}/${omitted}`);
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
  const fs = createMemoryFileSystem();
  await fs.writeFile("/a", new Uint8Array([1]));
  assert.equal((await run(createTarCommand(), ["-cf", "/out.tar", "--mtime=@1700000000", "a"], "", fs)).exitCode, 0);
  const result = await run(createTarCommand(), ["-tvf", "/out.tar"], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.endsWith(" 2023-11-14 22:13 a\n"), result.stdout);
});

for (const operand of ["release", "release/", "./release/"]) {
  for (const mode of ["t", "x"]) test(`tar --no-recursion selects only ${operand} in ${mode} mode`, async () => {
    const fs = createMemoryFileSystem();
    await fs.mkdir("/release/cmake", { recursive: true });
    await fs.writeFile("/release/install-sh", new TextEncoder().encode("script"));
    await fs.writeFile("/release/cmake/README.md", new TextEncoder().encode("readme"));
    await fs.symlink("install-sh", "/release/installer");
    const created = await run(createTarCommand(), ["-cf", "/archive.tar", "--sort=name", "release"], "", fs);
    assert.equal(created.exitCode, 0, created.stderr);
    await fs.mkdir("/dest");
    const result = await run(createTarCommand(), [`-${mode}vf`, "/archive.tar", "-C", "/dest", "--no-recursion", operand], "", fs);
    assert.equal(result.exitCode, 0, result.stderr);
    if (mode === "t") {
      assert.equal(result.stdout.trimEnd().split("\n").length, 1, result.stdout);
      assert.ok(result.stdout.endsWith("release/\n"), result.stdout);
    } else {
      assert.equal(result.stdout, "release/\n");
      assert.deepEqual(await fs.readdir("/dest/release"), []);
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
  const fs = createMemoryFileSystem();
  for (const dir of ["one", "two"]) {
    await fs.mkdir(`/${dir}`);
    await fs.writeFile(`/${dir}/a`, new Uint8Array([1]));
  }
  const result = await run(createTarCommand(), ["-cf", "/out.tar", "--no-recursion", "one", "--recursion", "two"], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await run(createTarCommand(), ["-tf", "/out.tar"], "", fs)).stdout, "one/\ntwo/\ntwo/a\n");
});

for (const show of [false, true]) test(`tar strips short members and displays extracted names (show=${show})`, async () => {
  const fs = createMemoryFileSystem();
  await fs.mkdir("/src");
  await fs.mkdir("/out");
  await fs.writeFile("/src/a", new TextEncoder().encode("payload"));
  assert.equal((await run(createTarCommand(), ["-cf", "/out.tar", "src"], "", fs)).exitCode, 0);
  const flags = ["--strip-components=1", ...(show ? ["--show-transformed-names"] : [])];
  const listed = await run(createTarCommand(), ["-tf", "/out.tar", ...flags], "", fs);
  assert.equal(listed.exitCode, 0, listed.stderr);
  assert.equal(listed.stdout, show ? "/\na\n" : "src/\nsrc/a\n");
  const extracted = await run(createTarCommand(), ["-xvf", "/out.tar", "-C", "/out", "--xform=s,a,b,", ...flags], "", fs);
  assert.equal(extracted.exitCode, 0, extracted.stderr);
  assert.equal(extracted.stdout, show ? "b\n" : "src/a\n");
  assert.equal(new TextDecoder().decode(await fs.readFile("/out/b")), "payload");
});

for (const strip of [1, 2]) for (const show of [false, true]) for (const verbose of [false, true]) {
  test(`tar stdin listing preserves stripped members (strip=${strip}, show=${show}, verbose=${verbose})`, async () => {
    const names = ["sub/", "sub/b.txt"];
    const archive = Buffer.concat([
      ...names.map(name => headerBytes({ name, type: name.endsWith("/") ? "5" : "0", linkname: "", size: 0, mode: 0o755, uid: 0, gid: 0, mtime: 0 })),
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
  const fs = createMemoryFileSystem();
  await fs.writeFile("/a", new Uint8Array());
  await fs.writeFile("/b", new Uint8Array());
  const result = await run(createTarCommand({ limits: { maxPatternSteps: 3 } }), ["-cf", "/out.tar", "--exclude=z", "a", "b"], "", fs);
  assert.equal(result.exitCode, 2);
  assert.ok(result.stderr.includes("exclude pattern work limit exceeded"), result.stderr);
});

for (const mode of ["c", "x"]) test(`tar ${mode} rejects transformed traversal names`, async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/a", new Uint8Array([1]));
  assert.equal((await run(createTarCommand(), ["-cf", "/out.tar", "a"], "", fs)).exitCode, 0);
  const result = await run(createTarCommand(), [`-${mode}f`, "/out.tar", "--transform=s,a,../escape,", "a"], "", fs);
  assert.equal(result.exitCode, 2, result.stderr);
  await assert.rejects(fs.stat("/escape"));
});

for (const selection of [[], ["-T", "/empty-list"]]) test(`tar delete preserves the archive with empty selection ${selection.join(" ")}`, async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/a", new TextEncoder().encode("payload\n"));
  await fs.link!("/a", "/b");
  await fs.writeFile("/empty-list", new Uint8Array());
  const created = await run(createTarCommand(), ["-cf", "/archive.tar", "a", "b"], "", fs);
  assert.equal(created.exitCode, 0, created.stderr);
  const before = await fs.readFile("/archive.tar");
  const result = await run(createTarCommand(), ["--delete", "-f", "/archive.tar", ...selection], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  const listed = await run(createTarCommand(), ["-tf", "/archive.tar"], "", fs);
  assert.equal(listed.exitCode, 0, listed.stderr);
  assert.equal(listed.stdout, "a\nb\n");
  assert.deepEqual(await fs.readFile("/archive.tar"), before);
});

for (const mode of ["-rf", "-uf", "--delete", "-Af"]) test(`tar mutation ${mode} uses retained reads and staged publication`, async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/a", new Uint8Array(256 * 1024).fill(37));
  await fs.writeFile("/b", new Uint8Array(256 * 1024).fill(42));
  assert.equal((await run(createTarCommand(), ["-cf", "/archive.tar", "a"], "", fs)).exitCode, 0);
  assert.equal((await run(createTarCommand(), ["-cf", "/other.tar", "b"], "", fs)).exitCode, 0);
  let reads = 0, writes = 0, publications = 0;
  const view = new Proxy(fs, { get(target, property) {
    if (property === "readFile" || property === "readStream" || property === "rm") return () => { throw new Error(`unexpected ${String(property)}`); };
    if (property === "openReadFile") return async (...args: Parameters<NonNullable<FileSystem["openReadFile"]>>) => {
      const handle = await fs.openReadFile!(...args);
      return { ...handle, read: async (...range: Parameters<typeof handle.read>) => {
        assert.ok(range[1] <= 65536);
        reads++;
        return handle.read(...range);
      } };
    };
    if (property === "createStagedFile") return async (...args: Parameters<NonNullable<FileSystem["createStagedFile"]>>) => {
      const stage = await fs.createStagedFile!(...args);
      assert.ok(stage.writer);
      return { ...stage, writer: { ...stage.writer, write: async (...args: Parameters<typeof stage.writer.write>) => {
        assert.ok(args[0].length <= 65536);
        await Promise.resolve();
        writes++;
        return stage.writer!.write(...args);
      } } };
    };
    if (property === "publishStagedFile") return async (...args: Parameters<NonNullable<FileSystem["publishStagedFile"]>>) => {
      publications++;
      return fs.publishStagedFile!(...args);
    };
    const value: unknown = Reflect.get(target, property);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const args = mode === "--delete" ? [mode, "-f", "/archive.tar", "a"] : [mode, "/archive.tar", mode === "-Af" ? "/other.tar" : "b"];
  const result = await run(createTarCommand(), args, "", view);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(reads > 0);
  assert.ok(writes > 0);
  assert.equal(publications, 1);
  assert.equal((await run(createTarCommand(), ["-tf", "/archive.tar"], "", fs)).stdout, mode === "--delete" ? "" : "a\nb\n");
});

for (const flags of [["-I", "zstd"], ["--use-compress-program=gzip"], ["-I", "gzip -9"], ["-Ibzip2"], ["--use-compress-program", "xz"]]) test(`tar compression program ${flags.join(" ")} round trips`, async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/a", new TextEncoder().encode("hi\n"));
  const created = await run(createTarCommand(), [...flags, "-cf", "archive", "a"], "", fs);
  assert.equal(created.exitCode, 0, created.stderr);
  assert.equal(created.stderr, "");
  const extracted = await run(createTarCommand(), [...flags, "-xOf", "archive"], "", fs);
  assert.equal(extracted.exitCode, 0, extracted.stderr);
  assert.equal(extracted.stderr, "");
  assert.equal(extracted.stdout, "hi\n");
  if (flags.includes("gzip -9")) assert.equal((await fs.readFile("/archive"))[8], 2);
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
  const fs = createMemoryFileSystem();
  await fs.writeFile("/a", new TextEncoder().encode("hi\n"));
  assert.deepEqual(await run(createTarCommand(), ["cf", "t.tar", `--mtime=${date}`, "a"], "", fs, env),
    { exitCode: 0, stdout: "", stderr: "" });
  const listed = await run(createTarCommand(), ["tvf", "t.tar"], "", fs, env);
  assert.equal(listed.exitCode, 0);
  assert.equal(listed.stderr, "");
  assert.equal(listed.stdout.trim().split(" ").filter(Boolean).slice(3, 5).join(" "), expected.slice(0, 16).split("T").join(" "));
  await fs.mkdir("/extracted");
  assert.equal((await run(createTarCommand(), ["xf", "t.tar", "-C", "/extracted"], "", fs, env)).exitCode, 0);
  assert.equal((await fs.stat("/extracted/a")).mtimeMs, Date.parse(expected));
});

for (const date of ["", " ", "@", "not-a-date"]) test(`tar rejects invalid mtime ${JSON.stringify(date)}`, async () => {
  const result = await run(createTarCommand(), ["cf", "t.tar", `--mtime=${date}`, "a"]);
  assert.equal(result.exitCode, 2);
  assert.ok(result.stderr.includes("invalid mtime:"));
});
