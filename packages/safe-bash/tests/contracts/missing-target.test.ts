import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createMemoryFuseFileSystem, createMountFuseFileSystem, createOverlayFuseFileSystem,
  createQuotaFuseFileSystem, createReadOnlyFuseFileSystem,
} from "poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, statFusePath, symlinkFusePath, writeFuseFile, type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { filesystemCommands } from "../../src/commands/filesystem.js";
import { toByteSource } from "../../src/contracts/io.js";

async function run(fs: FuseFileSystem, name: "realpath" | "cp", args: string[], signal = new AbortController().signal) {
  const out: Uint8Array[] = [], err: Uint8Array[] = [];
  const command = filesystemCommands().find(command => command.name === name)!;
  const result = await command.execute({ command: name, fs, args, signal, cwd: "/", env: {}, stdin: toByteSource(""),
    stdout: { async write(bytes) { out.push(bytes.slice()); } }, stderr: { async write(bytes) { err.push(bytes.slice()); } } });
  return { code: result.exitCode, out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString() };
}

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/real/deep", { recursive: true });
  await writeFuseFile(fs, "/real/file", new Uint8Array([65]));
  await mkdirFusePath(fs, "/locked", { mode: 0o600 });
  for (const [target, path] of [
    ["/real/deep", "/link"], ["/real/deep", "/existing-symlink"], ["/nope", "/dangling"],
    ["../nope", "/real/relative-dangling"], ["/dangling", "/outer"], ["/link", "/chain"],
    ["/loop", "/loop"], ["missing/../existing-symlink", "/target-dot"],
    ["/real/file", "/file-link"], ["/locked", "/locked-link"],
  ] as const) await symlinkFusePath(fs, target, path);
  return fs;
}

const missing: ReadonlyArray<readonly [string, string]> = [
  ["/", "/"], ["/./", "/"], [".", "/"], ["..", "/"], ["///", "/"], ["/real/deep", "/real/deep"],
  ["/link", "/real/deep"], ["/link/", "/real/deep"], ["/real/file", "/real/file"],
  ["/missing/a/b", "/missing/a/b"], ["/missing/../existing-symlink", "/real/deep"],
  ["/missing/../existing-symlink/new", "/real/deep/new"], ["/missing/../dangling", "/nope"],
  ["/missing/../real/file/child", "/real/file/child"], ["/link/new/../existing-symlink", "/real/deep/existing-symlink"],
  ["/link/../new", "/real/new"], ["/chain/new", "/real/deep/new"], ["/dangling", "/nope"],
  ["/dangling/", "/nope"], ["/dangling//", "/nope"], ["/dangling/x", "/nope/x"],
  ["/dangling//x", "/nope/x"], ["/dangling/./x", "/nope/x"], ["/dangling/./", "/nope"],
  ["/outer/x", "/nope/x"], ["/real/relative-dangling/x", "/nope/x"], ["/target-dot", "/real/deep"],
  ["/target-dot/", "/real/deep"], ["/real/file/new", "/real/file/new"], ["/file-link/new", "/real/file/new"],
  ["//link///new//child/", "/real/deep/new/child"], ["/./link/new", "/real/deep/new"],
  ["/link/new/.", "/real/deep/new"], ["/dangling/../real", "/real"], ["/dangling//../real", "/real"],
  ["/missing/..", "/"], ["/real/deep/../../missing", "/missing"], ["real//deep//", "/real/deep"],
  ["missing/../existing-symlink", "/real/deep"], ["dangling//child", "/nope/child"],
  ["/dangling/.//child", "/nope/child"], ["/real/deep/./.././new", "/real/new"],
  ["/é/link/new", "/real/deep/new"], ["/é/link/../new", "/real/new"], ["/missing//./../é/link", "/real/deep"],
  [`/missing/${"é".repeat(128)}`, `/missing/${"é".repeat(128)}`],
];
for (const [path, expected] of missing) test(`realpath -m resolves the physical prefix of ${JSON.stringify(path)}`, async () => {
  const fs = await fixture();
  await mkdirFusePath(fs, "/é");
  await symlinkFusePath(fs, "../real/deep/../deep", "/é/link");
  assert.deepEqual(await run(fs, "realpath", ["-m", "--", path]), { code: 0, out: expected + "\n", err: "" });
});

for (const path of ["x", "x/", "x//m", "/x/m", "//x/m", "x/m", "x/.", "x/..", "xx/m", "./x/m"]) {
  test(`realpath -m and -e distinguish a missing symlink target for ${path}`, async () => {
    const fs = createMemoryFuseFileSystem();
    for (const name of ["/x", "/xx"]) await symlinkFusePath(fs, "/absent", name);
    const expected = path.endsWith("..") ? "/" : path.endsWith("m") ? "/absent/m" : "/absent";
    assert.deepEqual(await run(fs, "realpath", ["-m", "--", path]), { code: 0, out: expected + "\n", err: "" });
    const existing = await run(fs, "realpath", ["-e", "--", path]);
    assert.equal(existing.code, 1);
    assert.equal(existing.out, "");
    assert.match(existing.err, /ENOENT/u);
  });
}

for (const [path, code] of [["/loop/x", "ELOOP"], ["/missing/a", "ENOENT"], ["/file-link/new", "ENOTDIR"],
  ["/locked/new", "EACCES"], ["/locked-link/new", "EACCES"], ["/real/relative-dangling/x", "ENOENT"]] as const) {
  test(`realpath -e preserves traversal failure ${code} for ${path}`, async () => {
    const result = await run(await fixture(), "realpath", ["-e", "--", path]);
    assert.equal(result.code, 1);
    assert.equal(result.out, "");
    assert.ok(result.err.includes(code), result.err);
  });
}

test("copy follows the existing physical parent and preserves the source when the parent is missing", async () => {
  const fs = await fixture();
  assert.deepEqual(await run(fs, "cp", ["/real/file", "/chain/new"]), { code: 0, out: "", err: "" });
  assert.deepEqual(await readFuseFile(fs, "/real/deep/new"), Uint8Array.of(65));
  for (const path of ["/missing/child", "/dangling/child", "/real/file/child", "/locked-link/child"]) {
    const result = await run(fs, "cp", ["/real/file", path]);
    assert.equal(result.code, 1);
    assert.equal(result.out, "");
    assert.ok(result.err);
    await assert.rejects(statFusePath(fs, path));
    assert.deepEqual(await readFuseFile(fs, "/real/file"), Uint8Array.of(65));
  }
});

test("composed filesystems resolve the same missing suffix through a symlink", async () => {
  const backend = await fixture();
  for (const fs of [
    createReadOnlyFuseFileSystem(backend),
    createMountFuseFileSystem([{ path: "/", core: backend, readOnly: false }]),
    createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower: backend }),
    createQuotaFuseFileSystem(backend, { maxBytes: 32 }),
  ]) assert.deepEqual(await run(fs, "realpath", ["-m", "/link/new"]), { code: 0, out: "/real/deep/new\n", err: "" });
});

test("cancelling missing-path resolution rejects with the caller's reason and stops lookups", async () => {
  for (const reason of [false, 0, "", null]) {
    const fs = await fixture(), controller = new AbortController();
    const lookup = fs.lookup.bind(fs);
    let lookups = 0;
    fs.lookup = async (...args) => {
      assert.ok(!controller.signal.aborted);
      lookups++;
      const result = await lookup(...args);
      controller.abort(reason);
      return result;
    };
    await assert.rejects(run(fs, "realpath", ["-m", "/link/missing"], controller.signal), error => error === reason);
    assert.equal(lookups, 1);
  }
});
