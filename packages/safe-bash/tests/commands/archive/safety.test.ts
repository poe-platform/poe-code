import { rmdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { readFuseDirectory, readFuseFile, mkdirFusePath, symlinkFusePath, removeFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { archive, binary, checksum, direct, fixture, header, member, record, source, wrapped } from "./helpers.js";

const malformed: readonly [string, () => Uint8Array, RegExp][] = [
  ["empty", () => new Uint8Array(), /truncated/u],
  ["short header", () => header("file").subarray(0, 511), /truncated/u],
  ["missing terminators", () => member("file", binary), /truncated/u],
  ["single terminator", () => Buffer.concat([member("file"), Buffer.alloc(512)]), /truncated/u],
  ["body truncation", () => Buffer.concat([header("file", binary), binary.subarray(0, 100)]), /truncated/u],
  ["padding truncation", () => Buffer.concat([header("file", Uint8Array.of(7)), Uint8Array.of(7)]), /truncated/u],
  ["checksum", () => { const bytes = archive(member("file")); bytes[0] = 77; return bytes; }, /checksum/u],
  ["invalid octal", () => { const bytes = archive(member("file")); bytes[124] = 57; checksum(bytes); return bytes; }, /numeric/u],
  ["unsafe integer", () => { const bytes = archive(member("file")); bytes.fill(255, 124, 136); bytes[124] = 128; checksum(bytes); return bytes; }, /numeric/u],
  ["negative size", () => { const bytes = archive(member("file")); bytes.fill(255, 124, 136); checksum(bytes); return bytes; }, /numeric/u],
  ["unknown type", () => archive(member("file", new Uint8Array(), "Z")), /unsupported.*type/u],
  ["device", () => archive(member("file", new Uint8Array(), "3")), /unsupported.*type/u],
  ["fifo", () => archive(member("file", new Uint8Array(), "6")), /unsupported.*type/u],
  ["GNU sparse", () => archive(member("file", new Uint8Array(), "S")), /unsupported.*type/u],
  ["sized symlink", () => archive(member("file", Uint8Array.of(1), "2", "target")), /nonzero/u],
  ["unknown format", () => { const bytes = archive(member("file")); bytes.set(Buffer.from("unknown!"), 257); checksum(bytes); return bytes; }, /unsupported.*format/u],
  ["PAX zero record", () => archive(member("pax", Buffer.from("0 path=x\n"), "x"), member("file")), /PAX/u],
  ["PAX wrong byte length", () => archive(member("pax", Buffer.from("11 path=雪\n"), "x"), member("file")), /PAX/u],
  ["PAX missing newline", () => archive(member("pax", Buffer.from("10 path=x!"), "x"), member("file")), /PAX/u],
  ["PAX oversize decimal", () => archive(member("pax", record("size", "999999999999999999999"), "x"), member("file")), /PAX/u],
  ["PAX bad timestamp", () => archive(member("pax", record("mtime", "Infinity"), "x"), member("file")), /PAX/u],
  ["PAX sparse keyword", () => archive(member("pax", record("GNU.sparse.map", "0,1"), "x"), member("file")), /unsupported PAX/u],
  ["PAX binary names", () => archive(member("pax", record("hdrcharset", "BINARY"), "x"), member("file")), /charset/u],
  ["orphan PAX", () => archive(member("pax", record("path", "renamed"), "x")), /orphan/u],
  ["invalid UTF8 name", () => { const bytes = archive(member("file")); bytes[0] = 255; checksum(bytes); return bytes; }, /UTF-8/u],
];

for (const [name, make, expected] of malformed) test(`malformed archive rejected: ${name}`, async () => {
  const { shell } = await fixture();
  try {
    const result = await shell.exec("tar tf -", { stdin: source(make(), 31) });
    assert.equal(result.exitCode, 2, result.stderr);
    assert.match(result.stderr, expected);
  } finally { await shell.dispose(); }
});

for (const trailing of [Uint8Array.of(0), Uint8Array.of(1)]) test(`tar ignores trailing byte ${trailing[0]} after complete end markers`, async () => {
  const { shell } = await fixture();
  try {
    const bytes = Buffer.concat([archive(member("file", binary)), trailing]);
    for (const mode of ["tf", "xOf"]) {
      const result = await shell.exec(`tar ${mode} -`, { stdin: source(bytes, 31) });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(result.stdoutBytes, mode === "tf" ? new TextEncoder().encode("file\n") : binary);
    }
  } finally { await shell.dispose(); }
});

for (const name of ["../escape", "a/../../escape", "/../escape", "a/../safe"]) test(`traversal cannot hide behind stripping or exclusion: ${name}`, async () => {
  const { fs, shell } = await fixture();
  try {
    for (const flags of ["", "--strip-components=2", "--exclude='*'"]) {
      const result = await shell.exec(`tar xf - -C /out ${flags}`, { stdin: archive(member(name, binary)) });
      assert.equal(result.exitCode, 2, result.stderr);
      assert.match(result.stderr, /parent component/u);
      assert.equal((await readFuseDirectory(fs, "/out")).length, 0);
    }
  } finally { await shell.dispose(); }
});

test("absolute member stripping, ./ roots, and safe nested relative symlinks", async () => {
  const { fs, shell } = await fixture();
  try {
    const bytes = archive(member("./", new Uint8Array(), "5"), member("/absolute", binary), member("nested/link", new Uint8Array(), "2", "../absolute"));
    const result = await shell.exec("tar xf - -C /out", { stdin: bytes });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stderr, /leading/u);
    assert.deepEqual(await readFuseFile(fs, "/out/absolute"), binary);
    assert.deepEqual(await readFuseFile(fs, "/out/nested/link"), binary);
  } finally { await shell.dispose(); }
});

for (const target of ["/work/outside", "../../work/outside"]) test(`escaping symlink target rejected: ${target}`, async () => {
  const { fs, shell } = await fixture();
  try {
    const result = await shell.exec("tar xf - -C /out", { stdin: archive(member("link", new Uint8Array(), "2", target)) });
    assert.equal(result.exitCode, 2, result.stderr);
    assert.match(result.stderr, /escapes extraction/u);
    assert.equal((await readFuseDirectory(fs, "/out")).length, 0);
  } finally { await shell.dispose(); }
});

test("preexisting and newly-created symlink ancestors never receive payload writes", async () => {
  const { fs, shell } = await fixture();
  try {
    await mkdirFusePath(fs, "/work/outside");
    await mkdirFusePath(fs, "/out/safe");
    for (const target of ["/work/outside", "safe"]) {
      await symlinkFusePath(fs, target, "/out/link");
      const result = await shell.exec("tar xf - -C /out", { stdin: archive(member("link/file", binary)) });
      assert.equal(result.exitCode, 2, result.stderr);
      await removeFusePath(fs, "/out/link");
    }
    const result = await shell.exec("tar xf - -C /out", { stdin: archive(member("link", new Uint8Array(), "2", "safe"), member("link/file", binary)) });
    assert.equal(result.exitCode, 2, result.stderr);
    assert.equal((await readFuseDirectory(fs, "/work/outside")).length, 0);
    assert.equal((await readFuseDirectory(fs, "/out/safe")).length, 0);
  } finally { await shell.dispose(); }
});

test("symlink target chains cannot hide a preexisting escape or symlink-before-dotdot", async () => {
  const { fs, shell } = await fixture();
  try {
    await symlinkFusePath(fs, "/work", "/out/escape");
    await symlinkFusePath(fs, "escape", "/out/chain");
    for (const target of ["escape/file", "chain/file", "chain/../file"]) {
      const result = await shell.exec("tar xf - -C /out", { stdin: archive(member("new", new Uint8Array(), "2", target)) });
      assert.equal(result.exitCode, 2, result.stderr);
      assert.match(result.stderr, /escapes extraction|non-leading/u);
      await assert.rejects(statFusePath(fs, "/out/new", { followFinal: false }), { code: "ENOENT" });
    }
  } finally { await shell.dispose(); }
});

test("safe nested symlink chains remain actual symlinks", async () => {
  const { fs, shell } = await fixture();
  try {
    const result = await shell.exec("tar xf - -C /out", { stdin: archive(member("file", binary), member("link", new Uint8Array(), "2", "file"), member("nested/link", new Uint8Array(), "2", "../link")) });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal((await statFusePath(fs, "/out/nested/link", { followFinal: false })).type, "symlink");
    assert.deepEqual(await readFuseFile(fs, "/out/nested/link"), binary);
  } finally { await shell.dispose(); }
});

test("explicit -C resolves its directory; unsafe hardlinks fail honestly", async () => {
  const { fs, shell } = await fixture();
  try {
    await symlinkFusePath(fs, "/out", "/work/rootlink");
    assert.equal((await shell.exec("tar xf - -C rootlink", { stdin: archive(member("file", binary)) })).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/out/file"), binary);
    await removeFusePath(fs, "/out/file");
    for (const target of ["../outside", "later", "hard"]) {
      const result = await shell.exec("tar xf - -C /out", { stdin: archive(member("hard", new Uint8Array(), "1", target), member("later", binary)) });
      assert.equal(result.exitCode, 2, result.stderr);
      assert.equal((await readFuseDirectory(fs, "/out")).length, 0);
    }
  } finally { await shell.dispose(); }
});

test("hardlink-only selection and stripped-away targets are not silently copied", async () => {
  const { fs, shell } = await fixture();
  try {
    const bytes = archive(member("file", binary), member("dir/hard", new Uint8Array(), "1", "file"));
    for (const flags of ["dir/hard", "--strip-components=1"]) {
      const result = await shell.exec(`tar xf - -C /out ${flags}`, { stdin: bytes });
      assert.equal(result.exitCode, 2, result.stderr);
      assert.equal((await readFuseDirectory(fs, "/out")).length, 0);
    }
  } finally { await shell.dispose(); }
});

test("nonempty directory replacement fails without deleting children", async () => {
  const { fs, shell } = await fixture();
  try {
    await mkdirFusePath(fs, "/out/dir");
    await writeFuseFile(fs, "/out/dir/keep", binary);
    const result = await shell.exec("tar xf - -C /out", { stdin: archive(member("dir", Buffer.from("wrong"))) });
    assert.equal(result.exitCode, 2, result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/out/dir/keep"), binary);
  } finally { await shell.dispose(); }
});

test("late corruption returns failure but does not promise rollback", async () => {
  const { fs, shell } = await fixture();
  try {
    const bad = header("bad"); bad[148] = 55;
    const result = await shell.exec("tar xf - -C /out", { stdin: Buffer.concat([member("accepted", binary), bad]) });
    assert.equal(result.exitCode, 2, result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/out/accepted"), binary);
  } finally { await shell.dispose(); }
});

for (const [name, limits, bytes] of [
  ["member", { maxMembers: 1 }, archive(member("first"), member("second"))],
  ["entry", { maxEntryBytes: 4 }, archive(member("file", binary))],
  ["total", { maxTotalBytes: 4 }, archive(member("file", binary))],
  ["archive", { maxArchiveBytes: 1024 }, archive(member("file", binary))],
  ["path", { maxPathBytes: 3 }, archive(member("long"))],
  ["depth", { maxDepth: 1 }, archive(member("one/two/three"))],
  ["PAX", { maxPaxBytes: 4 }, archive(member("pax", record("path", "long"), "x"), member("file"))],
  ["text", { maxTextBytes: 2 }, archive(member("file"))],
] as const) test(`${name} limit rejects before unbounded allocation`, async () => {
  const { shell } = await fixture({ limits });
  try {
    const result = await shell.exec("tar tf -", { stdin: bytes });
    assert.equal(result.exitCode, 2, result.stderr);
    assert.match(result.stderr, /limit/u);
  } finally { await shell.dispose(); }
});

for (const kind of ["trailer", "truncated", "bomb", "wrong format"]) test(`gzip ${kind} fails and settles`, async () => {
  const { shell } = await fixture({ limits: { maxArchiveBytes: 32 * 1024 } });
  try {
    let bytes = gzipSync(kind === "bomb" ? Buffer.alloc(2 * 1024 * 1024) : archive(member("file", binary)));
    if (kind === "trailer") bytes[bytes.length - 8] = bytes[bytes.length - 8]! ^ 255;
    if (kind === "truncated") bytes = bytes.subarray(0, -5);
    if (kind === "wrong format") bytes = Buffer.from("BZh-not-gzip");
    const result = await shell.exec("tar tzf -", { stdin: source(bytes, 7) });
    assert.equal(result.exitCode, 2, result.stderr);
  } finally { await shell.dispose(); }
});

test("source short/long reads and post-read replacement cannot silently succeed", async () => {
  const { fs, shell } = await fixture();
  await shell.dispose();
  await writeFuseFile(fs, "/work/file", binary);
  for (const bytes of [binary.subarray(0, -1), Buffer.concat([binary, Uint8Array.of(1)])]) {
    const adapter = wrapped(fs, { async read(_ino, _fh, offset, size) {
      return bytes.subarray(Number(offset), Number(offset) + size);
    } });
    const result = await direct(["cf", "-", "file"], adapter);
    assert.equal(result.exitCode, 2, result.stderr);
    assert.match(result.stderr, /source (grew|shrank)/u);
  }
  const adapter = wrapped(fs, { async read(ino, fh, offset, size, options) {
    const bytes = await fs.read(ino, fh, offset, size, options);
    if (!bytes.length) { await removeFusePath(fs, "/work/file"); await writeFuseFile(fs, "/work/file", binary); }
    return bytes;
  } });
  assert.equal((await direct(["cf", "-", "file"], adapter)).exitCode, 2);
});

test("input archive pathname and inode aliases cannot be overwritten during extraction", async () => {
  const { fs, shell } = await fixture();
  try {
    const bytes = archive(member("archive", binary));
    await writeFuseFile(fs, "/out/archive", bytes);
    const result = await shell.exec("tar xf /out/archive -C /out");
    assert.equal(result.exitCode, 2, result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/out/archive"), new Uint8Array(bytes));
  } finally { await shell.dispose(); }
});

test("concurrent parent symlink swap cannot redirect extraction", async () => {
  const { fs, shell } = await fixture();
  await shell.dispose();
  await mkdirFusePath(fs, "/out/sub");
  await mkdirFusePath(fs, "/private");
  let swapped = false;
  const originalLstat = fs.lookup.bind(fs);
  fs.lookup = async (parent, name, options) => {
    const stat = await originalLstat(parent, name, options);
    if (new TextDecoder().decode(name) === "sub" && !swapped) {
      swapped = true;
      await rmdirFusePath(fs, "/out/sub");
      await symlinkFusePath(fs, "../private", "/out/sub");
    }
    return stat;
  };
  const result = await direct(["xf", "-", "-C", "/out"], fs, { stdin: source(archive(member("sub/file", binary))) });
  assert.equal(swapped, true);
  assert.equal(result.exitCode, 2, result.stderr);
  assert.deepEqual(await readFuseDirectory(fs, "/private"), []);
});

for (const [name, type, target] of [["directory", "5", ""], ["symlink", "2", "../file"], ["hardlink", "1", "file"]]) {
  test(`concurrent parent swap cannot redirect ${name} extraction`, async () => {
    const { fs, shell } = await fixture();
    await shell.dispose();
    await mkdirFusePath(fs, "/out/sub");
    await mkdirFusePath(fs, "/private");
    const original = fs.lookup.bind(fs);
    let swapped = false;
    fs.lookup = async (parent, name, options) => {
      const stat = await original(parent, name, options);
      if (new TextDecoder().decode(name) === "sub" && !swapped) {
        swapped = true;
        await rmdirFusePath(fs, "/out/sub");
        await symlinkFusePath(fs, "../private", "/out/sub");
      }
      return stat;
    };
    const result = await direct(["xf", "-", "-C", "/out"], fs, {
      stdin: source(archive(member("file", binary), member("sub/entry", new Uint8Array(), type, target))),
    });
    assert.equal(swapped, true);
    assert.equal(result.exitCode, 2, result.stderr);
    assert.deepEqual(await readFuseDirectory(fs, "/private"), []);
  });
}

test("staged publication refuses a final symlink swapped before publication", async () => {
  const { fs, shell } = await fixture();
  await shell.dispose();
  await writeFuseFile(fs, "/private", binary, { mode: 0o600 });
  const view = wrapped(fs, { async publish(parent, name, input, options) {
    await fs.symlink!(parent, name, new TextEncoder().encode("/private"));
    return fs.publish!(parent, name, input, options);
  } });
  const input = source(archive(member("file", binary)));
  const before = await statFusePath(fs, "/private");
  const result = await direct(["xf", "-", "-C", "/out"], view, { stdin: input });
  assert.equal(result.exitCode, 2, result.stderr);
  const after = await statFusePath(fs, "/private");
  assert.equal(after.mode, before.mode);
  assert.equal(after.mtimeNs, before.mtimeNs);
});
