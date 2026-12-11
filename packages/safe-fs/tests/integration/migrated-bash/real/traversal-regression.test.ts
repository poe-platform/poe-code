import { createNodeFsBridge } from "../../../../src/node/filesystem.js";
import { accessFusePath, linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, readFuseFileStream, readlinkFusePath, realpathFusePath, removeFusePath, renameFusePath, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "../../../../src/runtime-core.js";
import assert from "node:assert/strict";
import * as native from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { inspect } from "node:util";
import { collectBytes } from "../../../../src/contracts/index.js";
import { openRealFuseFileSystem } from "../../../../src/fs/real/index.js";
import type { FuseFileSystem } from "../../../../src/runtime-core.js";
import { bytes, errno, fixture, text } from "./helpers.js";

test("verifier: operation paths follow a symlink before dot-dot for reads and writes", async (context) => {
  const { filesystem } = await fixture(context);
  await mkdirFusePath(filesystem, "/a/b", { recursive: true });
  await writeFuseFile(filesystem, "/a/x", bytes("RIGHT"));
  await writeFuseFile(filesystem, "/x", bytes("WRONG"));
  await symlinkFusePath(filesystem, "/a/b", "/link");
  assert.equal(text(await readFuseFile(filesystem, "/link/../x")), "RIGHT");
  assert.equal(await realpathFusePath(filesystem, "/link/../x"), "/a/x");
  await writeFuseFile(filesystem, "/link/../x", bytes("CHANGED"));
  assert.equal(text(await readFuseFile(filesystem, "/a/x")), "CHANGED");
  assert.equal(text(await readFuseFile(filesystem, "/x")), "WRONG");
  await renameFusePath(filesystem, "/link/../x", "/link/../renamed");
  assert.equal(text(await readFuseFile(filesystem, "/a/renamed")), "CHANGED");
  await removeFusePath(filesystem, "/link/../renamed");
  assert.equal(text(await readFuseFile(filesystem, "/x")), "WRONG");
});

test("verifier: dot, dot-dot, and trailing slash require traversable existing prefixes", async (context) => {
  const { filesystem } = await fixture(context);
  await writeFuseFile(filesystem, "/file", bytes("safe"));
  for (const path of ["/file/..", "/file/", "/file/.", "/file//", "/file/../missing"]) {
    await assert.rejects(statFusePath(filesystem, path), errno("ENOTDIR", path, "resolve"));
    await assert.rejects(statFusePath(filesystem, path, { followFinal: false }), errno("ENOTDIR"));
    await assert.rejects(realpathFusePath(filesystem, path), errno("ENOTDIR"));
  }
  for (const path of ["/missing/..", "/missing/.", "/missing/../file"]) {
    await assert.rejects(statFusePath(filesystem, path), errno("ENOENT"));
    await assert.rejects(writeFuseFile(filesystem, path, bytes("bad")), errno("ENOENT"));
  }
  assert.equal(text(await readFuseFile(filesystem, "/file")), "safe");
});

test("verifier: trailing slash never lets rm delete a regular file", async (context) => {
  const { filesystem } = await fixture(context);
  await writeFuseFile(filesystem, "/file", bytes("safe"));
  for (const recursive of [false, true]) {
    for (const force of [false, true]) {
      await assert.rejects(removeFusePath(filesystem, "/file/", { recursive, force }), errno("ENOTDIR"));
      assert.equal(text(await readFuseFile(filesystem, "/file")), "safe");
    }
  }
});

test("verifier: empty paths reject instead of silently referring to the root", async (context) => {
  const { filesystem } = await fixture(context);
  await writeFuseFile(filesystem, "safe", bytes("safe"));
  const operations = [
    () => realpathFusePath(filesystem, ""), () => statFusePath(filesystem, ""), () => statFusePath(filesystem, "", { followFinal: false }),
    () => readFuseDirectory(filesystem, ""), () => readFuseFile(filesystem, ""), () => accessFusePath(filesystem, ""),
    () => writeFuseFile(filesystem, "", bytes("bad")), () => writeFuseFile(filesystem, "", bytes("bad"), { flag: "a" }),
    () => mkdirFusePath(filesystem, ""), () => mkdirFusePath(filesystem, "", { recursive: true }),
    () => removeFusePath(filesystem, ""), () => renameFusePath(filesystem, "", "new"), () => renameFusePath(filesystem, "safe", ""),
    () => symlinkFusePath(filesystem, "safe", ""), () => readlinkFusePath(filesystem, ""),
    () => linkFusePath(filesystem, "safe", ""), () => setattrFusePath(filesystem, "", { size: 0n }),
    () => collectBytes(readFuseFileStream(filesystem, ""), { maxBytes: 100 }),
  ];
  for (const operation of operations) await assert.rejects(operation(), errno("ENOENT"));
  await assert.rejects(createNodeFsBridge(filesystem).copyFile("safe", ""), { code: "ENOENT" });
  await assert.rejects(createNodeFsBridge(filesystem).copyFile("", "new"), { code: "ENOENT" });
  assert.equal(text(await readFuseFile(filesystem, "safe")), "safe");
});

for (const suffix of [".", "./", "././", "child/..", "child/..//"]) {
  test(`verifier: destructive terminal ${suffix} operands preserve directories and content`, async (context) => {
    const { filesystem } = await fixture(context);
    await mkdirFusePath(filesystem, "/dir/child", { recursive: true });
    await mkdirFusePath(filesystem, "/other");
    await writeFuseFile(filesystem, "/dir/sentinel", bytes("keep"));
    await writeFuseFile(filesystem, "/dir/child/sentinel", bytes("child-keep"));
    const path = `/dir/${suffix}`;
    await assert.rejects(removeFusePath(filesystem, path, { recursive: true }), errno("EINVAL"));
    await assert.rejects(renameFusePath(filesystem, path, "/moved"), errno("EBUSY"));
    await assert.rejects(renameFusePath(filesystem, "/other", path), errno("EBUSY"));
    assert.equal(text(await readFuseFile(filesystem, "/dir/sentinel")), "keep");
    assert.equal(text(await readFuseFile(filesystem, "/dir/child/sentinel")), "child-keep");
    assert.equal((await statFusePath(filesystem, "/other")).type, "directory");
  });
}

test("invalid prefixes retain their errno before destructive terminal validation", async (context) => {
  const { filesystem } = await fixture(context);
  await writeFuseFile(filesystem, "file", bytes("safe"));
  for (const terminal of [".", ".."]) {
    await assert.rejects(removeFusePath(filesystem, `/file/${terminal}`, { recursive: true }), errno("ENOTDIR"));
    await assert.rejects(renameFusePath(filesystem, `/file/${terminal}`, "/other"), errno("ENOTDIR"));
    await assert.rejects(removeFusePath(filesystem, `/missing/${terminal}`, { recursive: true }), errno("ENOENT"));
  }
  assert.equal(text(await readFuseFile(filesystem, "file")), "safe");
});

test("verifier: absolute symlink targets retain their raw components and resolve before dot-dot", async (context) => {
  const { filesystem, root } = await fixture(context);
  await mkdirFusePath(filesystem, "/a/b", { recursive: true });
  await writeFuseFile(filesystem, "/a/x", bytes("RIGHT"));
  await writeFuseFile(filesystem, "/x", bytes("WRONG"));
  await symlinkFusePath(filesystem, "/a/b", "/link");
  for (const [index, target] of ["/link/../x", "//link///.././x"].entries()) {
    const alias = `/alias-${index}`;
    await symlinkFusePath(filesystem, target, alias);
    assert.equal(await readlinkFusePath(filesystem, alias), target);
    assert.equal(await native.readlink(`${root}${alias}`), target);
    assert.equal(text(await readFuseFile(filesystem, alias)), "RIGHT");
  }
  await symlinkFusePath(filesystem, "/a/x/", "/file-with-slash");
  await assert.rejects(statFusePath(filesystem, "/file-with-slash"), errno("ENOTDIR"));
});

test("verifier: safe nontraversable symlink targets can be created without resolving them", async (context) => {
  const { filesystem } = await fixture(context);
  await writeFuseFile(filesystem, "/file", bytes("safe"));
  for (const [index, target] of ["/file/child", "file/child", "/file/../missing"].entries()) {
    const alias = `/alias-${index}`;
    await symlinkFusePath(filesystem, target, alias);
    assert.equal(await readlinkFusePath(filesystem, alias), target);
    assert.equal((await statFusePath(filesystem, alias, { followFinal: false })).type, "symlink");
    await assert.rejects(statFusePath(filesystem, alias), errno("ENOTDIR"));
  }
  await symlinkFusePath(filesystem, "/missing/../file", "/missing-prefix");
  await assert.rejects(statFusePath(filesystem, "/missing-prefix"), errno("ENOENT"));
  await symlinkFusePath(filesystem, "loop", "loop");
  await symlinkFusePath(filesystem, "/loop", "loop-alias");
  await assert.rejects(statFusePath(filesystem, "loop-alias"), errno("ELOOP"));
  await symlinkFusePath(filesystem, "/file/../../outside", "/escape");
  assert.equal(await readlinkFusePath(filesystem, "/escape"), "/file/../../outside");
  await assert.rejects(statFusePath(filesystem, "/escape"), errno("ENOTDIR"));
  assert.equal(text(await readFuseFile(filesystem, "/file")), "safe");
});

test("verifier: missing trailing-slash destinations accept directories but never files", async (context) => {
  const { filesystem } = await fixture(context);
  await mkdirFusePath(filesystem, "/directory");
  await writeFuseFile(filesystem, "/directory/sentinel", bytes("keep"));
  await renameFusePath(filesystem, "/directory", "/newdirectory/");
  assert.equal(text(await readFuseFile(filesystem, "/newdirectory/sentinel")), "keep");
  await renameFusePath(filesystem, "/newdirectory/", "/again//");
  assert.equal(text(await readFuseFile(filesystem, "/again/sentinel")), "keep");
  await writeFuseFile(filesystem, "/file", bytes("safe"));
  await assert.rejects(renameFusePath(filesystem, "/file", "/newfile/"));
  await assert.rejects(writeFuseFile(filesystem, "/newfile/", bytes("bad")));
  await assert.rejects(symlinkFusePath(filesystem, "/file", "/newlink/"));
  assert.equal(text(await readFuseFile(filesystem, "/file")), "safe");
  await assert.rejects(statFusePath(filesystem, "/newfile"), errno("ENOENT"));
  await assert.rejects(statFusePath(filesystem, "/newlink"), errno("ENOENT"));
});

test("trailing directory requirements follow final symlinks for reads and refuse symlink removal", async (context) => {
  const { filesystem } = await fixture(context);
  await mkdirFusePath(filesystem, "/directory");
  await writeFuseFile(filesystem, "/directory/file", bytes("safe"));
  await symlinkFusePath(filesystem, "/directory", "/dirlink");
  assert.equal((await statFusePath(filesystem, "/dirlink", { followFinal: false })).type, "symlink");
  assert.equal((await statFusePath(filesystem, "/dirlink/", { followFinal: false })).type, "directory");
  assert.equal((await statFusePath(filesystem, "/dirlink/.", { followFinal: false })).type, "directory");
  await assert.rejects(readlinkFusePath(filesystem, "/dirlink/"), errno("EINVAL"));
  await assert.rejects(removeFusePath(filesystem, "/dirlink/", { recursive: true }), errno("ENOTDIR"));
  assert.equal((await statFusePath(filesystem, "/dirlink", { followFinal: false })).type, "symlink");
  assert.equal(text(await readFuseFile(filesystem, "/directory/file")), "safe");
});

test("recursive mkdir creates the prefixes actually traversed before dot-dot", async (context) => {
  const { filesystem } = await fixture(context);
  await mkdirFusePath(filesystem, "/new/../after", { recursive: true });
  assert.equal((await statFusePath(filesystem, "/new")).type, "directory");
  assert.equal((await statFusePath(filesystem, "/after")).type, "directory");
  await mkdirFusePath(filesystem, "/another/.", { recursive: true });
  assert.equal((await statFusePath(filesystem, "/another")).type, "directory");
  await assert.rejects(mkdirFusePath(filesystem, "/absent/."), errno("ENOENT"));
  await assert.rejects(statFusePath(filesystem, "/absent"), errno("ENOENT"));
  await symlinkFusePath(filesystem, "/target", "/dangling");
  await assert.rejects(mkdirFusePath(filesystem, "/dangling", { recursive: true }), errno("ENOENT"));
  await assert.rejects(mkdirFusePath(filesystem, "/dangling/child", { recursive: true }), errno("ENOTDIR"));
  await assert.rejects(statFusePath(filesystem, "/target"), errno("ENOENT"));
});

test("configured root resolution preserves symlink-before-dot-dot semantics", async (context) => {
  const { temporary } = await fixture(context);
  await native.mkdir(`${temporary}/actual/deep`, { recursive: true });
  await native.symlink("actual/deep", `${temporary}/root-alias`);
  const filesystem = await openRealFuseFileSystem(`${temporary}/root-alias/..`);
  context.after(() => filesystem.destroy());
  await writeFuseFile(filesystem, "sentinel", bytes("actual-root"));
  assert.equal(await native.readFile(`${temporary}/actual/sentinel`, "utf8"), "actual-root");
  await assert.rejects(native.stat(`${temporary}/sentinel`), { code: "ENOENT" });
});

test("verifier: public errors omit native host paths throughout inspection and cause chains", async (context) => {
  const { filesystem, root, temporary } = await fixture(context);
  await mkdirFusePath(filesystem, "dir");
  await writeFuseFile(filesystem, "file", bytes("safe"));
  const operations = [
    () => statFusePath(filesystem, "/absent"),
    () => renameFusePath(filesystem, "/absent", "/destination"),
    () => renameFusePath(filesystem, "/file", "/missing/destination"),
    () => createNodeFsBridge(filesystem).copyFile("/absent", "/destination"),
    () => removeFusePath(filesystem, "/dir"),
    () => writeFuseFile(filesystem, "/missing/file", bytes("bad")),
    () => collectBytes(readFuseFileStream(filesystem, "/absent"), { maxBytes: 100 }),
    () => openRealFuseFileSystem(`${temporary}/missing-root`),
  ];
  for (const operation of operations) {
    await assert.rejects(operation(), (error: unknown) => {
      const exposed = inspect(error, { depth: null, showHidden: true });
      assert.equal(exposed.includes(root), false, exposed);
      assert.equal(exposed.includes(temporary), false, exposed);
      assert.equal(JSON.stringify(error).includes(temporary), false);
      return true;
    });
  }
});

test("streaming producer errors preserve caller identity and completed bytes", async (context) => {
  const { filesystem, root } = await fixture(context);
  let reason: unknown;
  try { await native.stat(`${root}/native-source-error`); }
  catch (error) { reason = error; }
  assert.ok(reason instanceof Error);
  await assert.rejects(writeFuseFile(filesystem, "file", (async function* () {
    yield bytes("prefix");
    throw reason;
  })()), error => error === reason);
  assert.deepEqual(await readFuseFile(filesystem, "file"), bytes("prefix"));
});

async function result(action: () => Promise<unknown>): Promise<unknown> {
  try {
    const value = await action();
    return value instanceof Uint8Array ? { bytes: [...value] } : { value };
  } catch (error) {
    const failure = error as { code: string; info?: { code?: string } };
    return { code: failure.info?.code ?? failure.code };
  }
}

test("140 raw-path read operations preserve native traversal and directory requirements", async (context) => {
  const { filesystem, root, temporary } = await fixture(context);
  const oracle = join(temporary, "oracle");
  for (const directory of [root, oracle]) {
    await native.mkdir(`${directory}/a/b`, { recursive: true });
    await native.writeFile(`${directory}/a/x`, "RIGHT");
    await native.writeFile(`${directory}/x`, "WRONG");
    await native.writeFile(`${directory}/file`, "FILE");
    await native.symlink("a/b", `${directory}/link`);
    await native.symlink("file", `${directory}/filelink`);
    await native.symlink("missing", `${directory}/dangling`);
    await native.symlink("loop", `${directory}/loop`);
  }
  const paths = [
    "/link/../x", "/file/..", "/file/", "/file/.", "/missing/..", "/missing/.", "/missing/",
    "/a/b/../x", "/link/", "/link/.", "/a///b//../x", "/filelink/", "/dangling/..", "/loop/..",
    "/a/./b/../../x", "/a/x/..", "/a/b/../missing/..", "/file//", "/a/b/", "",
  ];
  for (const path of paths) {
    const host = path === "" ? "" : `${oracle}${path}`;
    const operations: [string, () => Promise<unknown>, () => Promise<unknown>][] = [
      ["stat", async () => (await statFusePath(filesystem, path)).type, async () => (await native.stat(host)).isDirectory() ? "directory" : "file"],
      ["lstat", async () => (await statFusePath(filesystem, path, { followFinal: false })).type, async () => {
        const stats = await native.lstat(host);
        return stats.isSymbolicLink() ? "symlink" : stats.isDirectory() ? "directory" : "file";
      }],
      ["readFile", () => readFuseFile(filesystem, path), () => native.readFile(host)],
      ["readStream", () => collectBytes(readFuseFileStream(filesystem, path), { maxBytes: 100 }), () => native.readFile(host)],
      ["readlink", () => readlinkFusePath(filesystem, path), () => native.readlink(host)],
      ["access", () => accessFusePath(filesystem, path), () => native.access(host)],
      ["readdir", async () => (await readFuseDirectory(filesystem, path)).map((entry) => Buffer.from(entry.name).toString()).sort(), async () => (await native.readdir(host)).sort()],
    ];
    for (const [name, actual, expected] of operations) {
      // Darwin accepts stat of a file symlink with a trailing slash. The
      // filesystem contract consistently requires a directory at that boundary.
      const expectedResult = path === "/filelink/" ? { code: "ENOTDIR" } : await result(expected);
      assert.deepEqual(await result(actual), expectedResult, `${name}(${JSON.stringify(path)})`);
    }
  }
});

test("dot-dot never cancels a missing virtual symlink target before traversal", async (context) => {
  const { filesystem, root, outside } = await fixture(context);
  await writeFuseFile(filesystem, "/safe", bytes("inside"));
  await native.symlink(outside, `${root}/escape`);
  const operations = [
    () => statFusePath(filesystem, "/escape/../safe"),
    () => readFuseFile(filesystem, "/escape/../safe"),
    () => writeFuseFile(filesystem, "/escape/../safe", bytes("bad")),
    () => removeFusePath(filesystem, "/escape/../safe", { recursive: true }),
    () => renameFusePath(filesystem, "/safe", "/escape/../moved"),
    () => createNodeFsBridge(filesystem).copyFile("/safe", "/escape/../copied"),
  ];
  for (const operation of operations) await assert.rejects(operation(), errno("ENOENT"));
  await assert.rejects(mkdirFusePath(filesystem, "/escape/../created", { recursive: true }), errno("ENOTDIR"));
  await symlinkFusePath(filesystem, "/escape/../safe", "/alias");
  assert.equal(await readlinkFusePath(filesystem, "/alias"), "/escape/../safe");
  await assert.rejects(readFuseFile(filesystem, "/alias"), errno("ENOENT"));
  assert.equal(text(await readFuseFile(filesystem, "/safe")), "inside");
  assert.equal(await native.readFile(`${outside}/secret`, "utf8"), "outside-secret");
  assert.deepEqual(await native.readdir(outside), ["secret"]);
});

async function snapshot(root: string): Promise<unknown[]> {
  const entries: unknown[] = [];
  for (const name of (await native.readdir(root)).sort()) {
    const path = `${root}/${name}`;
    const stats = await native.lstat(path);
    if (stats.isSymbolicLink()) entries.push([name, "symlink", await native.readlink(path)]);
    else if (stats.isDirectory()) entries.push([name, "directory", await snapshot(path)]);
    else entries.push([name, "file", [...await native.readFile(path)]]);
  }
  return entries;
}

test("80 raw-path mutations preserve traversal outcomes and complete tree snapshots", async (context) => {
  const { temporary } = await fixture(context);
  const operations: [string,
    (filesystem: FuseFileSystem, path: string) => Promise<unknown>,
    (root: string, path: string) => Promise<unknown>,
  ][] = [
    ["write", (filesystem, path) => writeFuseFile(filesystem, path, bytes("changed")), (root, path) => native.writeFile(`${root}${path}`, "changed")],
    ["append", (filesystem, path) => writeFuseFile(filesystem, path, bytes("added"), { flag: "a" }), (root, path) => native.appendFile(`${root}${path}`, "added")],
    ["truncate", async (filesystem, path) => { await setattrFusePath(filesystem, path, { size: 2n }); }, (root, path) => native.truncate(`${root}${path}`, 2)],
    ["mkdir", async (filesystem, path) => { await mkdirFusePath(filesystem, path); }, async (root, path) => { await native.mkdir(`${root}${path}`); }],
    ["mkdir-recursive", async (filesystem, path) => { await mkdirFusePath(filesystem, path, { recursive: true }); }, async (root, path) => { await native.mkdir(`${root}${path}`, { recursive: true }); }],
    ["rm", (filesystem, path) => removeFusePath(filesystem, path, { recursive: true }), (root, path) => native.rm(`${root}${path}`, { recursive: true })],
    ["rename-source", (filesystem, path) => renameFusePath(filesystem, path, "/moved"), (root, path) => native.rename(`${root}${path}`, `${root}/moved`)],
    ["rename-destination", (filesystem, path) => renameFusePath(filesystem, "/safe", path), (root, path) => native.rename(`${root}/safe`, `${root}${path}`)],
    ["copy-source", (filesystem, path) => createNodeFsBridge(filesystem).copyFile(path, "/copied"), (root, path) => native.copyFile(`${root}${path}`, `${root}/copied`)],
    ["copy-destination", (filesystem, path) => createNodeFsBridge(filesystem).copyFile("/safe", path), (root, path) => native.copyFile(`${root}/safe`, `${root}${path}`)],
  ];
  const paths = ["/file/", "/file/..", "/file/.", "/missing/../after", "/missing/.", "/missing/", "/link/../x", "/link/../new"];
  let index = 0;
  for (const path of paths) {
    for (const [name, actual, expected] of operations) {
      const root = `${temporary}/case-${index++}`;
      const oracle = `${root}-oracle`;
      for (const directory of [root, oracle]) {
        await native.mkdir(`${directory}/a/b`, { recursive: true });
        await native.writeFile(`${directory}/a/x`, "RIGHT");
        await native.writeFile(`${directory}/x`, "WRONG");
        await native.writeFile(`${directory}/safe`, "SAFE");
        await native.writeFile(`${directory}/file`, "FILE");
        await native.symlink("a/b", `${directory}/link`);
      }
      const filesystem = await openRealFuseFileSystem(root);
      context.after(() => filesystem.destroy());
      const label = `${name}(${path})`;
      const expectedResult = await result(() => expected(oracle, path));
      // FUSE helpers validate the trailing directory operand before opening a
      // writer; native copyFile can instead report EISDIR for these operands.
      const helperDirectoryError = (name === "write" || name === "append" || name === "copy-destination") && (path === "/file/" || path === "/missing/")
        ? { code: path === "/file/" ? "ENOTDIR" : "ENOENT" } : expectedResult;
      assert.deepEqual(await result(() => actual(filesystem, path)), helperDirectoryError, label);
      assert.deepEqual(await snapshot(root), await snapshot(oracle), `${label} side effects`);
    }
  }
});
