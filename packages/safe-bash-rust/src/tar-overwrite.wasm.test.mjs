import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, renameFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

for (const profile of ["warm-memory-fastpath", "strict-budgets-mount-dev", "overlay-cow-fs"]) {
  test(`tar --overwrite preserves existing hard links in WASM: ${profile}`, async () => {
    const shell = new RustWasmBash({ cwd: "/", forceNative: true, profile });
    try {
      for (const flag of ["", "--overwrite", "--skip-old-files", "--keep-old-files", "--keep-old-files --overwrite", "--overwrite --skip-old-files"])
      for (const payload of [Buffer.from("NEW"), Buffer.from([0, 255, 65, 10]), Buffer.alloc(0)]) {
        await writeFuseFile(shell.fs, "/a", payload);
        const setup = await shell.exec("chmod 644 a; touch -d @1700000000 a; tar --format=ustar -cf bundle.tar a; printf OLD > KEEP; chmod 600 KEEP; mkdir restored; ln KEEP restored/a");
        assert.equal(setup.exitCode, 0, setup.stderr);
        const original = await statFusePath(shell.fs, "/KEEP");
        const archive = await readFuseFile(shell.fs, "/bundle.tar");
        const result = await shell.exec(`tar ${flag} -xf bundle.tar -C restored`);
        assert.equal(result.exitCode, flag === "--keep-old-files" ? 2 : 0, result.stderr);
        for (const path of ["/KEEP", "/restored/a"]) {
          const updated = flag.endsWith("--overwrite") || (flag === "" && path === "/restored/a");
          assert.deepEqual(await readFuseFile(shell.fs, path), new Uint8Array(updated ? payload : Buffer.from("OLD")), `${flag} ${path}`);
          const stat = await statFusePath(shell.fs, path);
          assert.deepEqual([stat.mode & 0o777, stat.nlink], [updated ? 0o644 : 0o600, flag === "" ? 1n : 2n]);
          if (flag === "" && path === "/restored/a") assert.notDeepEqual([stat.dev, stat.ino], [original.dev, original.ino]);
          else assert.deepEqual([stat.dev, stat.ino], [original.dev, original.ino]);
          if (updated) assert.equal(stat.mtimeNs, 1700000000000000000n);
        }
        assert.deepEqual(await readFuseFile(shell.fs, "/bundle.tar"), archive);
        assert.equal((await shell.exec("rm -rf a KEEP restored bundle.tar")).exitCode, 0);
      }
      assert.equal(shell._companion, null);
    } finally { await shell.dispose(); }
  });
}

test("tar --overwrite keeps archive aliases and quota failures unchanged in WASM", async () => {
  for (const failure of ["archive", "quota"]) {
    const shell = new RustWasmBash({ cwd: "/", forceNative: true, memoryFsOptions: { maxBytes: 30000 } });
    try {
      const payload = Buffer.alloc(4096, 88);
      await writeFuseFile(shell.fs, "/a", payload);
      assert.equal((await shell.exec("tar --format=ustar -cf bundle.tar a; rm a; mkdir restored")).exitCode, 0);
      const archive = await readFuseFile(shell.fs, "/bundle.tar");
      assert.equal((await shell.exec(failure === "archive"
        ? "ln bundle.tar KEEP; ln KEEP restored/a"
        : "printf OLD > KEEP; chmod 600 KEEP; ln KEEP restored/a")).exitCode, 0);
      if (failure === "quota") await writeFuseFile(shell.fs, "/filler", Buffer.alloc(30000 - archive.length - 3));
      const before = await statFusePath(shell.fs, "/KEEP");
      const result = await shell.exec("tar --overwrite -xf bundle.tar -C restored");
      assert.equal(result.exitCode, 2, result.stderr);
      assert.ok(result.stderr.includes(failure === "archive" ? "input archive" : "ENOSPC"), result.stderr);
      for (const path of ["/KEEP", "/restored/a"]) {
        assert.deepEqual(await readFuseFile(shell.fs, path), failure === "archive" ? archive : new Uint8Array(Buffer.from("OLD")));
        const stat = await statFusePath(shell.fs, path);
        assert.deepEqual([stat.dev, stat.ino, stat.mode, stat.nlink, stat.changeVersion], [before.dev, before.ino, before.mode, before.nlink, before.changeVersion]);
      }
      assert.deepEqual(await readFuseFile(shell.fs, "/bundle.tar"), archive);
      if (failure === "quota") {
        const retry = await shell.exec("rm filler; tar --overwrite -xf bundle.tar -C restored");
        assert.equal(retry.exitCode, 0, retry.stderr);
        assert.deepEqual(await readFuseFile(shell.fs, "/KEEP"), new Uint8Array(payload));
      }
    } finally { await shell.dispose(); }
  }
});

for (const failure of ["cancel", "revision", "ancestor"]) {
  test(`tar --overwrite retains WASM publication guards and cleanup: ${failure}`, {skip: !WebAssembly.Suspending}, async () => {
    const shell = new RustWasmBash({ cwd: "/", forceNative: true });
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const stopped = new Error("stop extraction");
    assert.equal((await shell.exec("printf NEW > a; tar --format=ustar -cf bundle.tar a")).exitCode, 0);
    const archive = await readFuseFile(shell.fs, "/bundle.tar");
    await writeFuseFile(fs, "/bundle.tar", archive);
    await mkdirFusePath(fs, "/restored");
    await writeFuseFile(fs, "/KEEP", Buffer.from("OLD"), {mode: 0o600});
    await linkFusePath(fs, "/KEEP", "/restored/a");
    const before = await statFusePath(fs, "/KEEP");
    const handles = new Set(), open = fs.open.bind(fs), release = fs.release.bind(fs), publish = fs.publish.bind(fs);
    fs.open = async (...args) => { const handle = await open(...args); handles.add(handle); return handle; };
    fs.release = async (ino, handle, ...args) => { await release(ino, handle, ...args); handles.delete(handle); };
    let injected = false;
    fs.publish = async (parent, name, source, options) => {
      const guarded = async function* () {
        for await (const bytes of source) {
          injected = true;
          if (failure === "cancel") controller.abort(stopped);
          if (failure === "revision") await writeFuseFile(fs, "/KEEP", Buffer.from("RIVAL"));
          if (failure === "ancestor") {
            await renameFusePath(fs, "/restored", "/moved");
            await mkdirFusePath(fs, "/restored");
          }
          yield bytes;
        }
      };
      return publish(parent, name, guarded(), options);
    };
    try {
      const pending = shell.exec("tar --overwrite -xf bundle.tar -C restored", {fs, signal: controller.signal});
      if (failure === "cancel") await assert.rejects(pending, error => error === stopped);
      else {
        const result = await pending;
        assert.equal(result.exitCode, 2, result.stderr);
        assert.ok(result.stderr.includes("EAGAIN"), result.stderr);
      }
      assert.equal(injected, true);
      assert.equal(handles.size, 0);
      for (const path of ["/KEEP", failure === "ancestor" ? "/moved/a" : "/restored/a"]) {
        assert.deepEqual(await readFuseFile(fs, path), new Uint8Array(Buffer.from(failure === "revision" ? "RIVAL" : "OLD")));
        const stat = await statFusePath(fs, path);
        assert.deepEqual([stat.dev, stat.ino, stat.mode, stat.nlink], [before.dev, before.ino, before.mode, before.nlink]);
        if (failure !== "revision") assert.equal(stat.changeVersion, before.changeVersion);
      }
      assert.deepEqual(await readFuseFile(fs, "/bundle.tar"), archive);
      assert.deepEqual((await readFuseDirectory(fs, "/restored")).map(e => Buffer.from(e.name).toString()), failure === "ancestor" ? [] : ["a"]);
      fs.publish = publish;
      if (failure !== "ancestor") {
        const retry = await shell.exec("tar --overwrite -xf bundle.tar -C restored", {fs});
        assert.equal(retry.exitCode, 0, retry.stderr);
        assert.deepEqual(await readFuseFile(fs, "/KEEP"), new Uint8Array(Buffer.from("NEW")));
        assert.equal(handles.size, 0);
      }
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}
