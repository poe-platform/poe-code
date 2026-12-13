import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import {
  linkFusePath, readFuseDirectory, readFuseFile, removeFusePath, statFusePath, writeFuseFile,
} from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

for (const [flags, backup] of [["-b", "b~"], ["--backup=numbered", "b.~1~"]]) {
  test(`cp ${flags} copies separate hard links with exact bytes and identities`, async () => {
    const shell = new RustWasmBash({cwd: "/", forceNative: true});
    try {
      for (const payload of [Buffer.from("PAYLOAD"), Buffer.from("a\0b\n"), Buffer.alloc(0)]) {
        await writeFuseFile(shell.fs, "/a", payload, {mode: 0o640});
        assert.equal((await shell.exec("ln a b")).exitCode, 0);
        const original = await statFusePath(shell.fs, "/a");
        const result = await shell.exec(`cp ${flags} a b`);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
        for (const path of ["a", "b", backup]) {
          assert.deepEqual(await readFuseFile(shell.fs, "/" + path), new Uint8Array(payload));
          const stat = await statFusePath(shell.fs, "/" + path);
          assert.deepEqual([stat.type, stat.mode & 0o777, stat.nlink], ["file", 0o640, path === "b" ? 1n : 2n]);
          if (path === "b") assert.notDeepEqual([stat.dev, stat.ino], [original.dev, original.ino]);
          else assert.deepEqual([stat.dev, stat.ino], [original.dev, original.ino]);
        }
        assert.equal((await shell.exec(`rm a b '${backup}'`)).exitCode, 0);
      }
    } finally { await shell.dispose(); }
  });
}

test("cp backup retains same-binding and destructive-backup refusals", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [setup, command] of [
      ["ln a b", "cp a b"],
      ["", "cp -b a a"],
      ["", "cp --backup=numbered a ./a"],
      ["ln -s . via", "cp -b a via/a"],
      ["ln a b; ln a b~", "cp -b a b"],
      ["ln a b; ln a b~", "cp -b b~ b"],
      ["printf OLD > b; ln a b~", "cp -b b~ b"],
    ]) {
      assert.equal((await shell.exec("printf PAYLOAD > a; " + setup)).exitCode, 0);
      const names = (await readFuseDirectory(shell.fs, "/")).map(e => Buffer.from(e.name).toString());
      const before = await statFusePath(shell.fs, "/a");
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 1, command);
      assert.equal(result.stdout, "");
      assert.equal((await statFusePath(shell.fs, "/a")).changeVersion, before.changeVersion);
      assert.deepEqual(await readFuseFile(shell.fs, "/a"), new Uint8Array(Buffer.from("PAYLOAD")));
      assert.deepEqual((await readFuseDirectory(shell.fs, "/")).map(e => Buffer.from(e.name).toString()), names);
      assert.equal((await shell.exec("rm -f a b b~ via")).exitCode, 0);
    }
  } finally { await shell.dispose(); }
});

for (const [flags, backup] of [["-b", "b~"], ["--backup=numbered", "b.~1~"]])
for (const race of ["cancel", "source", "destination", "backup"]) {
  test(`cp ${flags} hard-link backup preserves publication guards and cleanup: ${race}`, {skip: !WebAssembly.Suspending}, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new RustWasmBash({cwd: "/", forceNative: true});
    const controller = new AbortController(), stopped = new Error("stop copying");
    const payload = Buffer.from("PAYLOAD");
    await writeFuseFile(fs, "/a", payload);
    await linkFusePath(fs, "/a", "/b");
    const handles = new Set(), open = fs.open.bind(fs), release = fs.release.bind(fs);
    const read = fs.read.bind(fs), publish = fs.publish.bind(fs);
    let injected = false;
    fs.open = async (...args) => { const handle = await open(...args); handles.add(handle); return handle; };
    fs.release = async (ino, handle, ...args) => { await release(ino, handle, ...args); handles.delete(handle); };
    fs.read = async (...args) => {
      const chunk = await read(...args);
      if (!injected && (race === "cancel" || race === "source")) {
        injected = true;
        if (race === "cancel") controller.abort(stopped);
        else await writeFuseFile(fs, "/a", Buffer.from("CHANGED"));
      }
      return chunk;
    };
    fs.publish = async (...args) => {
      if (!injected && (race === "destination" || race === "backup")) {
        injected = true;
        const path = race === "destination" ? "/b" : "/" + backup;
        if (race === "destination") await removeFusePath(fs, path);
        await writeFuseFile(fs, path, Buffer.from("RIVAL"));
      }
      return publish(...args);
    };
    try {
      const pending = shell.exec(`cp ${flags} a b`, {fs, signal: controller.signal});
      if (race === "cancel") await assert.rejects(pending, error => error === stopped);
      else {
        const result = await pending;
        assert.equal(result.exitCode, 1);
        assert.ok(result.stderr.includes(race === "backup" ? "EEXIST" : "EAGAIN"), result.stderr);
      }
      assert.equal(injected, true);
      assert.equal(handles.size, 0);
      for (const path of ["/a", "/b"]) {
        const expected = race === "source" ? "CHANGED" : race === "destination" && path === "/b" ? "RIVAL" : "PAYLOAD";
        assert.deepEqual(await readFuseFile(fs, path), new Uint8Array(Buffer.from(expected)));
      }
      if (race === "backup") assert.deepEqual(await readFuseFile(fs, "/" + backup), new Uint8Array(Buffer.from("RIVAL")));
      else await assert.rejects(statFusePath(fs, "/" + backup), {code: "ENOENT"});
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => Buffer.from(e.name).toString()).sort(),
        race === "backup" ? ["a", "b", backup].sort() : ["a", "b"]);
      fs.read = read;
      fs.publish = publish;
      const retry = await shell.exec(`cp ${flags} a b`, {fs});
      assert.deepEqual([retry.exitCode, retry.stdout, retry.stderr], [0, "", ""]);
      assert.deepEqual(await readFuseFile(fs, "/b"), await readFuseFile(fs, "/a"));
      assert.equal(handles.size, 0);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
