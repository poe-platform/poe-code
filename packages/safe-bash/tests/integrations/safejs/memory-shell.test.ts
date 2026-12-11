import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseFile, statFusePath, symlinkFusePath } from "@poe-code/safe-fs/core";
import { makeFsModule } from "@poe-code/safe-js";
import { Shell } from "../../../src/shell/index.js";
import { makeSafeJsShellModule } from "../../../src/integrations/safejs/index.js";

test("native guest module preserves symlink-before-parent resolution and trailing separators", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/inside/target/deep", { recursive: true });
  await writeFuseFile(fs, "/inside/target/file", Buffer.from("target"));
  await writeFuseFile(fs, "/inside/file", Buffer.from("inside"));
  await symlinkFusePath(fs, "/inside/target/deep", "/inside/link");
  const bridge = makeFsModule({ adapter: fs, root: "/inside", cwd: "/inside" });
  assert.equal(await bridge.readFile("link/../file", "utf8"), "target");
  assert.equal(await bridge.readFile("/inside/link/../file", "utf8"), "target");
  await assert.rejects(bridge.stat("file/"), { code: "ENOTDIR" });
  await assert.rejects(bridge.stat("missing/../file"), { code: "ENOENT" });
  await mkdirFusePath(fs, "/inside/target/tree/child", { recursive: true });
  await writeFuseFile(fs, "/inside/target/tree/child/file", Buffer.from("nested"));
  assert.deepEqual(await bridge.readdir("link/../tree", { recursive: true }), ["child", "child/file"]);
  await bridge.cp("link/../tree", "/inside/copy", { recursive: true });
  assert.equal(await bridge.readFile("/inside/copy/child/file", "utf8"), "nested");
  await mkdirFusePath(fs, "/outside/deep", { recursive: true });
  await writeFuseFile(fs, "/outside/file", Buffer.from("outside"));
  await symlinkFusePath(fs, "/outside/deep", "/inside/escape");
  await assert.rejects(bridge.readFile("escape/../file", "utf8"), { code: "EACCES" });
  await assert.rejects(bridge.readFile("/inside/escape/../file", "utf8"), { code: "EACCES" });
  await assert.rejects(bridge.cp("escape/../file", "/inside/blocked"), { code: "EACCES" });
  await assert.rejects(statFusePath(fs, "/inside/blocked", { followFinal: false }), { code: "ENOENT" });
  assert.equal(Buffer.from(await readFuseFile(fs, "/outside/file")).toString(), "outside");
});

test("memory metadata, hardlinks, and truncate operate through the native guest module", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const bridge = makeFsModule({ adapter: fs });
  await bridge.writeFile("/file", "hello", { mode: 0o640 });
  assert.equal((await bridge.stat("/file")).mode & 0o777, 0o640);
  await bridge.link("/file", "/alias");
  await bridge.truncate("/alias", 2);
  assert.equal(await bridge.readFile("/file", "utf8"), "he");
  await bridge.chmod("/alias", "600");
  await bridge.utimes("/file", 1.5, new Date(3000));
  const stats = await bridge.stat("/file");
  assert.equal(stats.mode & 0o777, 0o600);
  assert.equal(stats.atimeMs, 1500);
  assert.equal(stats.mtimeMs, 3000);
  assert.equal(stats.nlink, 2);
});

test("concrete Shell preserves the native filesystem through execution views", { timeout: 3000 }, async t => {
  const fs = createMemoryFuseFileSystem();
  const otherFs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: otherFs });
  t.after(async () => { await shell.dispose(); await fs.destroy(); await otherFs.destroy(); });
  shell.register({
    name: "relay",
    async execute(context) {
      assert.notEqual(context.fs, fs);
      const actual = await context.fs.lookup(context.fs.root, Buffer.from("input"));
      const expected = await fs.lookup(fs.root, Buffer.from("input"));
      try { assert.deepEqual([actual.attr.dev, actual.attr.ino], [expected.attr.dev, expected.attr.ino]); }
      finally { await context.fs.forget(actual.ino, 1); await fs.forget(expected.ino, 1); }
      for await (const bytes of context.stdin) await context.stdout.write(bytes);
      return { exitCode: 0 };
    },
  });
  const controller = new AbortController();
  const module = makeSafeJsShellModule(shell, {
    fs, signal: controller.signal, replayPolicy: "read-side-effect", declareHostOperation: (operation) => operation,
  });
  const bridge = makeFsModule({ adapter: fs, signal: controller.signal });
  await bridge.writeFile("/input", "shared content");
  const result = await module.exec("relay < /input | relay > /output");
  assert.equal(result.exitCode, 0);
  assert.equal(await bridge.readFile("/output", "utf8"), "shared content");
  assert.deepEqual(Object.keys(result), ["stdout", "stderr", "exitCode"]);
  await assert.rejects(statFusePath(otherFs, "/output"), { code: "ENOENT" });
});
