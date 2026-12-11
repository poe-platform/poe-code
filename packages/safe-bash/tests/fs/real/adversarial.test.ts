import { createNodeFsBridge } from "@poe-code/safe-fs";
import { accessFusePath, linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, readFuseFileStream, readlinkFusePath, realpathFusePath, removeFusePath, renameFusePath, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as native from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { collectBytes, toByteSource } from "../../../src/contracts/index.js";
import { openRealFuseFileSystem } from "../../../src/fs/real/index.js";
import { bytes, errno, fixture, text } from "./helpers.js";

test("raw traversal cannot turn virtual absolute or parent paths into host paths", async (context) => {
  const { filesystem, outside } = await fixture(context);
  await mkdirFusePath(filesystem, "root-other");
  await writeFuseFile(filesystem, "/../../root-other/../secret", bytes("inside"));
  assert.equal(text(await readFuseFile(filesystem, "../../secret")), "inside");
  assert.equal(await native.readFile(join(outside, "secret"), "utf8"), "outside-secret");
  await mkdirFusePath(filesystem, "//nested///child/./", { recursive: true });
  await writeFuseFile(filesystem, "nested/child/../file", bytes("normalized"));
  assert.equal(text(await readFuseFile(filesystem, "/nested/file")), "normalized");
  await assert.rejects(readFuseFile(filesystem, join(outside, "secret")), errno("ENOENT"));
  await assert.rejects(realpathFusePath(filesystem, ""), errno("ENOENT"));
});

test("POSIX names are not URL decoded or interpreted as Windows paths", async (context) => {
  const { filesystem } = await fixture(context);
  for (const path of ["..\\secret", "%2e%2e", "C:\\secret", "semi;colon", "雪\nfile"]) {
    await writeFuseFile(filesystem, path, bytes(path));
    assert.equal(text(await readFuseFile(filesystem, path)), path);
  }
  assert.equal((await readFuseDirectory(filesystem, "/")).length, 5);
});

for (const variant of ["absolute", "relative", "nested", "absolute-parent"] as const) {
  test(`${variant} host symlink targets resolve only inside the virtual root`, async (context) => {
    const { filesystem, root, outside } = await fixture(context);
    if (variant === "nested") {
      await native.mkdir(join(root, "inside"));
      await native.symlink(outside, join(root, "inside", "hop"));
      await native.symlink("inside/hop", join(root, "escape"));
    } else {
      const target = variant === "absolute" ? outside
        : variant === "relative" ? "../root-other"
          : `${root}/../root-other`;
      await native.symlink(target, join(root, "escape"));
    }
    await writeFuseFile(filesystem, "safe", bytes("safe"));
    const operations = [
      () => readFuseFile(filesystem, "escape/secret"),
      () => statFusePath(filesystem, "escape/secret"),
      () => statFusePath(filesystem, "escape/secret", { followFinal: false }),
      () => readFuseDirectory(filesystem, "escape"),
      () => realpathFusePath(filesystem, "escape/secret"),
      () => accessFusePath(filesystem, "escape/secret"),
      () => writeFuseFile(filesystem, "escape/secret", bytes("bad")),
      () => writeFuseFile(filesystem, "escape/new", bytes("bad")),
      () => writeFuseFile(filesystem, "escape/secret", bytes("bad"), { flag: "a" }),
      () => setattrFusePath(filesystem, "escape/secret", { size: 0n }),
      () => setattrFusePath(filesystem, "escape/secret", { mode: 0o600 }),
      () => setattrFusePath(filesystem, "escape/secret", { atimeNs: 1_000_000_000n, mtimeNs: 1_000_000_000n }),
      () => removeFusePath(filesystem, "escape/secret"),
      () => renameFusePath(filesystem, "escape/secret", "stolen"),
      () => renameFusePath(filesystem, "safe", "escape/secret"),
      () => createNodeFsBridge(filesystem).copyFile("escape/secret", "stolen"),
      () => createNodeFsBridge(filesystem).copyFile("safe", "escape/secret"),
      () => linkFusePath(filesystem, "escape/secret", "stolen-link"),
      () => linkFusePath(filesystem, "safe", "escape/new"),
      () => symlinkFusePath(filesystem, "/safe", "escape/new-link"),
      () => collectBytes(readFuseFileStream(filesystem, "escape/secret"), { maxBytes: 100 }),
      () => writeFuseFile(filesystem, "escape/secret", toByteSource("bad")),
    ];
    for (const operation of operations) await assert.rejects(operation(), errno("ENOENT"));
    await assert.rejects(mkdirFusePath(filesystem, "escape/new/deep", { recursive: true }), errno("ENOTDIR"));
    await removeFusePath(filesystem, "escape/new", { force: true });
    await symlinkFusePath(filesystem, "escape/secret", "new-link");
    assert.equal(await readlinkFusePath(filesystem, "new-link"), "escape/secret");
    await assert.rejects(readFuseFile(filesystem, "new-link"), errno("ENOENT"));
    assert.equal(await native.readFile(join(outside, "secret"), "utf8"), "outside-secret");
    assert.deepEqual(await native.readdir(outside), ["secret"]);
    assert.equal(text(await readFuseFile(filesystem, "safe")), "safe");
  });
}

test("final external symlinks can be inspected, renamed, replaced, and removed without following", async (context) => {
  const { filesystem, root, outside } = await fixture(context);
  await native.symlink(join(outside, "secret"), join(root, "escape"));
  assert.equal((await statFusePath(filesystem, "escape", { followFinal: false })).type, "symlink");
  assert.equal(await readlinkFusePath(filesystem, "escape"), join(outside, "secret"));
  await assert.rejects(readFuseFile(filesystem, "escape"), errno("ENOENT"));
  await assert.rejects(writeFuseFile(filesystem, "escape", bytes("bad"), { flag: "wx" }), errno("EEXIST"));
  await renameFusePath(filesystem, "escape", "renamed");
  await removeFusePath(filesystem, "renamed", { recursive: true });
  await native.symlink(outside, join(root, "escape"));
  await writeFuseFile(filesystem, "safe", bytes("safe"));
  await renameFusePath(filesystem, "safe", "escape");
  assert.equal(text(await readFuseFile(filesystem, "escape")), "safe");
  assert.equal(await native.readFile(join(outside, "secret"), "utf8"), "outside-secret");
});

test("recursive removal never follows symlink children to an outside tree", async (context) => {
  const { filesystem, root, outside } = await fixture(context);
  await mkdirFusePath(filesystem, "tree");
  await native.symlink(outside, join(root, "tree", "outside"));
  await removeFusePath(filesystem, "tree", { recursive: true });
  assert.equal(await native.readFile(join(outside, "secret"), "utf8"), "outside-secret");
});

test("dangling external symlinks cannot create files or recursive directories outside", async (context) => {
  const { filesystem, root, outside } = await fixture(context);
  await native.symlink(join(outside, "missing"), join(root, "dangling"));
  await assert.rejects(writeFuseFile(filesystem, "dangling", bytes("bad")), errno("ENOENT"));
  await assert.rejects(mkdirFusePath(filesystem, "dangling/child", { recursive: true }), errno("ENOTDIR"));
  await writeFuseFile(filesystem, "safe", bytes("safe"));
  await assert.rejects(createNodeFsBridge(filesystem).copyFile("safe", "dangling"), errno("ENOENT"));
  assert.deepEqual(await native.readdir(outside), ["secret"]);
});

test("symlink targets retain parent components and clamp resolution at the virtual root", async (context) => {
  const { filesystem, outside } = await fixture(context);
  await mkdirFusePath(filesystem, "dir");
  await symlinkFusePath(filesystem, "../root-other/secret", "escape");
  await symlinkFusePath(filesystem, "../../root-other/secret", "dir/escape");
  assert.equal(await readlinkFusePath(filesystem, "escape"), "../root-other/secret");
  assert.equal(await readlinkFusePath(filesystem, "dir/escape"), "../../root-other/secret");
  await assert.rejects(readFuseFile(filesystem, "escape"), errno("ENOENT"));
  await assert.rejects(readFuseFile(filesystem, "dir/escape"), errno("ENOENT"));
  await mkdirFusePath(filesystem, "root-other");
  await writeFuseFile(filesystem, "root-other/secret", bytes("inside"));
  assert.equal(text(await readFuseFile(filesystem, "escape")), "inside");
  assert.equal(text(await readFuseFile(filesystem, "dir/escape")), "inside");
  await symlinkFusePath(filesystem, "../missing", "dir/allowed");
  assert.equal(await readlinkFusePath(filesystem, "dir/allowed"), "../missing");
  await symlinkFusePath(filesystem, "/../../virtual", "absolute-escape");
  assert.equal(await readlinkFusePath(filesystem, "absolute-escape"), "/../../virtual");
  await writeFuseFile(filesystem, "absolute-escape", bytes("virtual"));
  assert.equal(text(await readFuseFile(filesystem, "virtual")), "virtual");
  assert.equal(await native.readFile(join(outside, "secret"), "utf8"), "outside-secret");
  assert.deepEqual(await native.readdir(outside), ["secret"]);
});

test("symlink target dot-dot follows actual directories rather than lexical shortcuts", async (context) => {
  const { filesystem, root } = await fixture(context);
  await mkdirFusePath(filesystem, "first");
  await mkdirFusePath(filesystem, "second/deep", { recursive: true });
  await writeFuseFile(filesystem, "first/file", bytes("wrong"));
  await writeFuseFile(filesystem, "second/file", bytes("right"));
  await symlinkFusePath(filesystem, "/second/deep", "first/hop");
  await symlinkFusePath(filesystem, "first/hop/../file", "link");
  assert.equal(text(await readFuseFile(filesystem, "link")), "right");
  assert.equal(await realpathFusePath(filesystem, "link"), "/second/file");
  await native.symlink("../root-other/../root/second/file", join(root, "leave-and-return"));
  await assert.rejects(readFuseFile(filesystem, "leave-and-return"), errno("ENOENT"));
});

test("self and multi-link cycles produce ELOOP, while lstat and rm do not follow them", async (context) => {
  const { filesystem } = await fixture(context);
  await symlinkFusePath(filesystem, "self", "self");
  await symlinkFusePath(filesystem, "second", "first");
  await symlinkFusePath(filesystem, "first", "second");
  for (const path of ["self", "first", "second"]) {
    await assert.rejects(statFusePath(filesystem, path), errno("ELOOP"));
    await assert.rejects(readFuseFile(filesystem, path), errno("ELOOP"));
    await assert.rejects(writeFuseFile(filesystem, path, bytes("bad")), errno("ELOOP"));
    assert.equal((await statFusePath(filesystem, path, { followFinal: false })).type, "symlink");
  }
  await removeFusePath(filesystem, "self");
  await removeFusePath(filesystem, "first");
  await removeFusePath(filesystem, "second");
});

test("40 symlink traversals succeed but 41 report ELOOP", async (context) => {
  const { filesystem, root } = await fixture(context);
  await writeFuseFile(filesystem, "target", bytes("target"));
  for (let index = 40; index >= 0; index--) {
    await native.symlink(index === 40 ? "target" : `link-${index + 1}`, join(root, `link-${index}`));
  }
  assert.equal(text(await readFuseFile(filesystem, "link-1")), "target");
  await assert.rejects(readFuseFile(filesystem, "link-0"), errno("ELOOP"));
});

test("all root aliases resist removal and replacement", async (context) => {
  const { filesystem } = await fixture(context);
  await writeFuseFile(filesystem, "file", bytes("keep"));
  for (const path of ["/", "//"]) {
    await assert.rejects(removeFusePath(filesystem, path, { recursive: true, force: true }), errno("EBUSY"));
    await assert.rejects(renameFusePath(filesystem, "file", path), errno("EBUSY"));
    await assert.rejects(renameFusePath(filesystem, path, "other"), errno("EBUSY"));
  }
  for (const path of [".", ".."]) {
    await assert.rejects(removeFusePath(filesystem, path, { recursive: true, force: true }), errno("EINVAL"));
    await assert.rejects(renameFusePath(filesystem, "file", path), errno("EBUSY"));
    await assert.rejects(renameFusePath(filesystem, path, "other"), errno("EBUSY"));
  }
  await assert.rejects(removeFusePath(filesystem, "", { recursive: true, force: true }), errno("ENOENT"));
  await assert.rejects(renameFusePath(filesystem, "file", ""), errno("ENOENT"));
  await assert.rejects(renameFusePath(filesystem, "", "other"), errno("ENOENT"));
  await removeFusePath(filesystem, "/missing/..", { recursive: true, force: true });
  await assert.rejects(renameFusePath(filesystem, "file", "/missing/.."), errno("ENOENT"));
  await assert.rejects(renameFusePath(filesystem, "/missing/..", "other"), errno("ENOENT"));
  assert.equal(text(await readFuseFile(filesystem, "file")), "keep");
});

test("retained roots stay bound when their host path is replaced with a symlink", async (context) => {
  const { filesystem, temporary, root, outside } = await fixture(context);
  const alias = join(temporary, "alias");
  await native.symlink(root, alias);
  const aliased = await openRealFuseFileSystem(alias);
  context.after(() => aliased.destroy());
  await native.unlink(alias);
  await native.symlink(outside, alias);
  await writeFuseFile(aliased, "inside", bytes("inside"));
  assert.equal(text(await readFuseFile(filesystem, "inside")), "inside");
  await native.rename(root, join(temporary, "original-root"));
  await native.symlink(outside, root);
  await assert.rejects(readFuseFile(filesystem, "secret"), errno("ENOENT"));
  await writeFuseFile(aliased, "secret", bytes("inside retained root"));
  assert.equal(await native.readFile(join(temporary, "original-root", "secret"), "utf8"), "inside retained root");
  assert.equal(await native.readFile(join(outside, "secret"), "utf8"), "outside-secret");
});

test("invalid paths and numeric arguments are rejected without mutation", async (context) => {
  const { filesystem } = await fixture(context);
  await writeFuseFile(filesystem, "safe", bytes("safe"));
  const operations = [
    () => readFuseFile(filesystem, "bad\0path"),
    () => writeFuseFile(filesystem, "bad\0path", bytes("bad")),
    () => renameFusePath(filesystem, "safe", "bad\0path"),
    () => symlinkFusePath(filesystem, "bad\0target", "link"),
    () => setattrFusePath(filesystem, "safe", { mode: -1 }),
    () => setattrFusePath(filesystem, "safe", { atimeNs: NaN as unknown as bigint, mtimeNs: 0n }),
    () => setattrFusePath(filesystem, "safe", { size: 1.5 as unknown as bigint }),
    () => accessFusePath(filesystem, "safe", 8),
    () => writeFuseFile(filesystem, "safe", bytes("bad"), { mode: -1 }),
  ];
  for (const operation of operations) await assert.rejects(operation(), errno("EINVAL"));
  assert.equal(text(await readFuseFile(filesystem, "safe")), "safe");
  assert.deepEqual((await readFuseDirectory(filesystem, "/")).map((entry) => Buffer.from(entry.name).toString()), ["safe"]);
});

async function withSocket(root: string, action: (pid: number) => Promise<void>): Promise<void> {
  const child = spawn(process.execPath, ["--input-type=module", "--eval", `
    import { createServer } from "node:net";
    const server = createServer();
    const fail = error => {
      process.stderr.write(error.message + "\\n");
      process.exitCode = 1;
      process.stdin.destroy();
    };
    server.on("error", fail);
    process.stdin.resume();
    process.stdin.once("end", () => server.close(error => { if (error) fail(error); }));
    server.listen("socket", () => process.stdout.write("ready"));
  `], { cwd: root, env: {}, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  let streamError: Error | undefined;
  let timedOut = false;
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
  for (const stream of [child.stdin, child.stdout, child.stderr]) stream.on("error", (error: Error) => { streamError ??= error; });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => {
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  const ready = new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => reject(new Error(stderr || `Socket fixture closed before readiness: ${code}/${signal}`)));
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
      if (stdout === "ready") resolve();
      else if (!"ready".startsWith(stdout)) reject(new Error("Invalid socket fixture readiness"));
    });
  });
  const deadline = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, 5000);
  let failed = false;
  let failure: unknown;
  try {
    await ready;
    assert.ok(child.pid);
    assert.equal((await native.lstat(join(root, "socket"))).isSocket(), true);
    await action(child.pid);
  } catch (error) { failed = true; failure = error; }
  try { child.stdin.end(); }
  catch (error) { if (!failed) { failed = true; failure = error; } child.kill("SIGKILL"); }
  const outcome = await closed;
  clearTimeout(deadline);
  if (failed) throw failure;
  if (streamError) throw streamError;
  assert.equal(timedOut, false, "Socket fixture exceeded its shutdown deadline");
  assert.equal(outcome.code, 0, stderr);
  assert.equal(outcome.signal, null);
  assert.equal(stderr, "");
  for (const stream of [child.stdin, child.stdout, child.stderr]) assert.equal(stream.destroyed, true);
  await assert.rejects(native.lstat(join(root, "socket")), { code: "ENOENT" });
}

test("special filesystem nodes retain their native type and refuse ordinary byte I/O", async (context) => {
  const { filesystem, root } = await fixture(context);
  await withSocket(root, async () => {
    assert.equal((await statFusePath(filesystem, "socket")).type, "socket");
    await assert.rejects(readFuseFile(filesystem, "socket"), errno("ENOTSUP"));
    await assert.rejects(writeFuseFile(filesystem, "socket", bytes("bad")), errno("ENOTSUP"));
    assert.deepEqual((await readFuseDirectory(filesystem, "/")).map(entry => ({ name: Buffer.from(entry.name).toString(), type: entry.type })), [{ name: "socket", type: "socket" }]);
  });
});

for (const reason of [undefined, null, false, 0, "", new Error("socket assertion failed")]) {
  test(`socket fixture awaits child shutdown after primary rejection: ${String(reason)}`, async (context) => {
    const { root } = await fixture(context);
    let pid: number | undefined;
    await assert.rejects(withSocket(root, async childPid => { pid = childPid; throw reason; }), error => error === reason);
    const childPid = pid;
    assert.ok(childPid);
    assert.throws(() => process.kill(childPid, 0), { code: "ESRCH" });
    await assert.rejects(native.lstat(join(root, "socket")), { code: "ENOENT" });
  });
}

test("socket fixture bind failure preserves the existing entry and never runs product assertions", async (context) => {
  const { root } = await fixture(context);
  await native.writeFile(join(root, "socket"), "sentinel");
  await assert.rejects(withSocket(root, async () => { assert.fail("Socket fixture was not ready"); }), /EADDRINUSE/u);
  assert.equal(await native.readFile(join(root, "socket"), "utf8"), "sentinel");
});

test("socket fixture spawn failure is awaited without masking ENOENT", async (context) => {
  const { root } = await fixture(context);
  await assert.rejects(withSocket(join(root, "missing"), async () => { assert.fail("Socket fixture did not spawn"); }), { code: "ENOENT" });
});
