import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { linkFusePath, mkdirFusePath, readFuseFile, readlinkFusePath, renameFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createTarCommand, type TarLimits } from "./index.js";
import { headerBytes } from "./format.js";

// GNU tar 1.35 accepts existing unselected targets and hardlinked symlinks.
// Forward links follow this package's documented extraction contract; GNU tar
// 1.35 rejects those USTAR entries instead of deferring them.
function archive(entries: Array<[name: string, type: string, value: string]>): Uint8Array {
  return Buffer.concat([...entries.flatMap(([name, type, value]) => {
    const body = type === "0" ? Buffer.from(value) : Buffer.alloc(0);
    return [headerBytes({ name, type, linkname: type === "1" || type === "2" ? value : "", size: body.length, mode: type === "5" ? 0o755 : 0o644, uid: 0, gid: 0, mtimeNs: 0n }), body, Buffer.alloc((512 - body.length % 512) % 512)];
  }), Buffer.alloc(1024)]);
}

async function run(fs: FuseFileSystem, args: string[], limits?: Partial<TarLimits>) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createTarCommand(limits ? { limits } : {}).execute({
    command: "tar", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

for (const forward of [true, false]) test(`tar extracts chained hardlinks, forward=${forward}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const entries: Array<[string, string, string]> = [["alias", "1", "nested/middle"], ["nested/middle", "1", "nested/target"], ["nested/target", "0", "contents"]];
    if (!forward) entries.reverse();
    await writeFuseFile(fs, "/archive", archive(entries));
    await mkdirFusePath(fs, "/out");
    assert.deepEqual(await run(fs, ["xvf", "/archive", "-C", "/out"]), { exitCode: 0, stdout: entries.map(([name]) => `${name}\n`).join(""), stderr: "" });
    for (const name of ["alias", "nested/middle"]) {
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/out/${name}`)), "contents");
      assert.equal((await statFusePath(fs, `/out/${name}`)).ino, (await statFusePath(fs, "/out/nested/target")).ino);
    }
  } finally { await fs.destroy(); }
});

for (const existing of ["absent", "file", "directory", "symlink"]) test(`tar replaces ${existing} destinations with hardlinks across directories`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/out/destination", { recursive: true });
    await writeFuseFile(fs, "/out/other", Buffer.from("untouched"));
    const path = "/out/destination/alias";
    if (existing === "file") await writeFuseFile(fs, path, Buffer.from("old"));
    if (existing === "directory") await mkdirFusePath(fs, path);
    if (existing === "symlink") await symlinkFusePath(fs, "../other", path);
    await writeFuseFile(fs, "/archive", archive([
      ["source/", "5", ""], ["destination/", "5", ""],
      ["source/data", "0", "payload"], ["destination/alias", "1", "source/data"],
    ]));
    assert.deepEqual(await run(fs, ["xf", "/archive", "-C", "/out"]), { exitCode: 0, stdout: "", stderr: "" });
    const source = await statFusePath(fs, "/out/source/data", { followFinal: false });
    const alias = await statFusePath(fs, path, { followFinal: false });
    assert.equal(alias.type, "file");
    assert.equal(alias.ino, source.ino);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), "payload");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out/source/data")), "payload");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out/other")), "untouched");
  } finally { await fs.destroy(); }
});

for (const existing of ["directory", "symlink"]) test(`tar preserves ${existing} destinations if the hardlink source changes before removal`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/out/destination", { recursive: true });
    const path = "/out/destination/alias";
    if (existing === "directory") await mkdirFusePath(fs, path);
    else await symlinkFusePath(fs, "../other", path);
    const original = await statFusePath(fs, path, { followFinal: false });
    await writeFuseFile(fs, "/archive", archive([["source/data", "0", "payload"], ["destination/alias", "1", "source/data"]]));
    let removed = false;
    const view = new Proxy(fs, { get(target, key) {
      if (key === (existing === "directory" ? "rmdir" : "unlink")) return async (...args: Parameters<NonNullable<FuseFileSystem["unlink"]>>) => {
        removed = true;
        await writeFuseFile(fs, "/replacement", Buffer.from("concurrent"));
        await renameFusePath(fs, "/replacement", "/out/source/data");
        return fs[key]!(...args);
      };
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const result = await run(view, ["xf", "/archive", "-C", "/out"]);
    assert.ok(removed);
    assert.equal(result.exitCode, 2, result.stderr);
    const retained = await statFusePath(fs, path, { followFinal: false });
    assert.equal(retained.ino, original.ino);
    assert.equal(retained.type, existing);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out/source/data")), "concurrent");
  } finally { await fs.destroy(); }
});

for (const symlink of [false, true]) test(`tar links an existing unselected target, symlink=${symlink}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/out");
    if (symlink) await symlinkFusePath(fs, "missing", "/out/target");
    else await writeFuseFile(fs, "/out/target", Buffer.from("existing"));
    await writeFuseFile(fs, "/archive", archive([["target", "0", "unselected"], ["alias", "1", "target"]]));
    assert.deepEqual(await run(fs, ["xf", "/archive", "-C", "/out", "alias"]), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal((await statFusePath(fs, "/out/alias", { followFinal: false })).ino, (await statFusePath(fs, "/out/target", { followFinal: false })).ino);
    if (symlink) assert.equal(await readlinkFusePath(fs, "/out/alias"), "missing");
    else assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out/alias")), "existing");
  } finally { await fs.destroy(); }
});

for (const format of ["v7", "ustar", "pax", "gnu"]) test(`tar preserves hardlinked symlinks in ${format} creation and extraction`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await symlinkFusePath(fs, "missing", "/first");
    await linkFusePath(fs, "/first", "/second");
    assert.deepEqual(await run(fs, ["cf", "/archive", `--format=${format}`, "first", "second"]), { exitCode: 0, stdout: "", stderr: "" });
    const listing = await run(fs, ["tvf", "/archive"]);
    assert.equal(listing.exitCode, 0, listing.stderr);
    assert.ok(listing.stdout.includes("first -> missing\n"), listing.stdout);
    assert.ok(listing.stdout.includes("second link to first\n"), listing.stdout);
    await mkdirFusePath(fs, "/out");
    assert.deepEqual(await run(fs, ["xf", "/archive", "-C", "/out"]), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal(await readlinkFusePath(fs, "/out/second"), "missing");
    assert.equal((await statFusePath(fs, "/out/first", { followFinal: false })).ino, (await statFusePath(fs, "/out/second", { followFinal: false })).ino);
  } finally { await fs.destroy(); }
});

test("tar does not let deferred links overwrite a later archive member", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/archive", archive([["alias", "1", "target"], ["alias", "0", "later"], ["target", "0", "target"]]));
    assert.deepEqual(await run(fs, ["xf", "/archive"]), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/alias")), "later");
  } finally { await fs.destroy(); }
});

for (const entries of [
  [["alias", "1", "missing"]],
  [["alias", "1", "second"], ["second", "1", "alias"]],
] satisfies Array<Array<[string, string, string]>>) test(`tar reports unresolved hardlinks: ${entries.length} entries`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/archive", archive(entries));
    const result = await run(fs, ["xf", "/archive"]);
    assert.equal(result.exitCode, 2);
    assert.ok(result.stderr.includes("hardlink target"), result.stderr);
    await assert.rejects(statFusePath(fs, "/alias"));
  } finally { await fs.destroy(); }
});

for (const target of ["../outside/file", "redirect/file", "directory", "nested/symlink"]) test(`tar confines hardlink target ${target}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/out/nested", { recursive: true });
    await mkdirFusePath(fs, "/out/directory");
    await mkdirFusePath(fs, "/outside");
    await writeFuseFile(fs, "/outside/file", Buffer.from("untouched"));
    await symlinkFusePath(fs, "/outside", "/out/redirect");
    await symlinkFusePath(fs, "../inside", "/out/nested/symlink");
    await writeFuseFile(fs, "/archive", archive([["alias", "1", target]]));
    const result = await run(fs, ["xf", "/archive", "-C", "/out"]);
    assert.equal(result.exitCode, 2);
    await assert.rejects(statFusePath(fs, "/out/alias", { followFinal: false }));
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/outside/file")), "untouched");
  } finally { await fs.destroy(); }
});

test("tar bounds pending hardlinks by the member limit", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/archive", archive([["a", "1", "target"], ["b", "1", "target"], ["target", "0", "value"]]));
    const result = await run(fs, ["xf", "/archive"], { maxMembers: 1 });
    assert.equal(result.exitCode, 2);
    assert.ok(result.stderr.includes("member/header limit"), result.stderr);
    await assert.rejects(statFusePath(fs, "/a"));
  } finally { await fs.destroy(); }
});

for (const option of ["--skip-old-files", "--keep-old-files"]) test(`tar honors ${option} before resolving a missing hardlink target`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/alias", Buffer.from("keep"));
    await writeFuseFile(fs, "/archive", archive([["alias", "1", "missing"]]));
    assert.deepEqual(await run(fs, ["xf", "/archive", option]), option === "--skip-old-files"
      ? { exitCode: 0, stdout: "", stderr: "" }
      : { exitCode: 2, stdout: "", stderr: "tar: alias: Cannot open: File exists\ntar: Exiting with failure status due to previous errors\n" });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/alias")), "keep");
  } finally { await fs.destroy(); }
});

test("tar resolves forward symlink targets after stripping and relocation", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/out");
    await writeFuseFile(fs, "/archive", archive([["prefix/alias", "1", "prefix/target"], ["prefix/target", "2", "missing"]]));
    assert.deepEqual(await run(fs, ["xf", "/archive", "-C", "/out", "--strip-components=1", "--one-top-level=restored"]), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal(await readlinkFusePath(fs, "/out/restored/alias"), "missing");
    assert.equal((await statFusePath(fs, "/out/restored/alias", { followFinal: false })).ino, (await statFusePath(fs, "/out/restored/target", { followFinal: false })).ino);
  } finally { await fs.destroy(); }
});

test("tar binds deferred links to the first target, before a later replacement", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/archive", archive([["alias", "1", "target"], ["target", "0", "first"], ["target", "0", "second"]]));
    assert.deepEqual(await run(fs, ["xf", "/archive"]), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/alias")), "first");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/target")), "second");
  } finally { await fs.destroy(); }
});

for (const changed of ["target", "alias"]) test(`tar rejects concurrent ${changed} replacement during hardlink publication`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/target", Buffer.from("original"));
    await writeFuseFile(fs, "/archive", archive([["alias", "1", "target"]]));
    let linked = false;
    const view = new Proxy(fs, { get(target, key) {
      if (key === "link") return async (...args: Parameters<NonNullable<FuseFileSystem["link"]>>) => {
        linked = true;
        await writeFuseFile(fs, `/${changed}`, Buffer.from("concurrent"));
        return fs.link!(...args);
      };
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const result = await run(view, ["xf", "/archive"]);
    assert.ok(linked);
    assert.equal(result.exitCode, 2, result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/${changed}`)), "concurrent");
    if (changed === "target") await assert.rejects(statFusePath(fs, "/alias"));
  } finally { await fs.destroy(); }
});
