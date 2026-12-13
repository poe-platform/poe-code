import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, createOverlayFuseFileSystem } from "@poe-code/safe-fs";
import {
  createDeviceFuseFileSystem, mkdirFusePath, readFuseFile, readlinkFusePath, statFusePath,
  symlinkFusePath, writeFuseFile,
} from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

test("ordinary cp uses descriptor output on a caller overlay and keeps guarded replacements", {skip: !WebAssembly.Suspending}, async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const bytes = text => new TextEncoder().encode(text);
  const fs = createOverlayFuseFileSystem({lower, upper});
  const shell = new RustWasmBash({fs, cwd: "/", deviceView: "provided"});
  try {
    await mkdirFusePath(lower, "/src/below", {recursive: true});
    await writeFuseFile(lower, "/src/below/data", bytes("lower"));
    await mkdirFusePath(upper, "/src");
    await symlinkFusePath(upper, "below", "/src/a");

    const fresh = await shell.exec("cp -R /src/below /fresh");
    assert.deepEqual([fresh.exitCode, fresh.stdout, fresh.stderr], [0, "", ""]);
    assert.deepEqual(await readFuseFile(fs, "/fresh/data"), bytes("lower"));

    await writeFuseFile(fs, "/fresh/data", bytes("longer old destination"));
    const overwrite = await shell.exec("cp /src/below/data /fresh/data");
    assert.deepEqual([overwrite.exitCode, overwrite.stdout, overwrite.stderr], [0, "", ""]);
    assert.deepEqual(await readFuseFile(fs, "/fresh/data"), bytes("lower"));

    await writeFuseFile(fs, "/fresh/data", bytes("keep destination"));
    await writeFuseFile(fs, "/fresh/data~", bytes("keep backup"));
    for (const flags of ["-b", "--remove-destination"]) {
      const guarded = await shell.exec(`cp ${flags} /src/below/data /fresh/data`);
      assert.equal(guarded.exitCode, 1, flags);
      assert.match(guarded.stderr, /ENOTSUP:/, flags);
      assert.deepEqual(await readFuseFile(fs, "/fresh/data"), bytes("keep destination"));
      assert.deepEqual(await readFuseFile(fs, "/fresh/data~"), bytes("keep backup"));
    }

    const recursive = await shell.exec("cp -RL /src /dst");
    assert.deepEqual([recursive.exitCode, recursive.stdout, recursive.stderr],
      [1, "", "cp: ENOENT: no such file or directory, realpath '/src/a'\n"]);
    assert.equal((await statFusePath(fs, "/dst")).type, "directory");
    assert.equal(await readlinkFusePath(fs, "/src/a"), "below");
    await assert.rejects(readFuseFile(fs, "/dst/a/data"), {code: "ENOENT"});
  } finally {
    await shell.dispose();
    await fs.destroy();
    await upper.destroy();
    await lower.destroy();
  }
});

for (const forceNative of [false, true]) {
  test(`cp reads character devices without revisions (forceNative=${forceNative})`, async () => {
    const shell = new RustWasmBash({cwd: "/", forceNative});
    try {
      const setup = await shell.exec("printf PAYLOAD > regular; ln -s /dev/null null-link");
      assert.equal(setup.exitCode, 0, setup.stderr);
      const device = await statFusePath(shell.fs, "/dev/null");
      assert.equal(device.type, "character");
      for (const [command, expected] of [
        ["cp regular out", "PAYLOAD"],
        ["cat /dev/null > out", ""],
        ["cp /dev/null out", ""],
        ["cp null-link out", ""],
        ["cp -b /dev/null out", ""],
        ["cp --remove-destination /dev/null out", ""],
      ]) {
        for (const existing of [false, true]) {
          const reset = await shell.exec(`rm -f out out~${existing ? "; printf KEEP > out" : ""}`);
          assert.equal(reset.exitCode, 0, reset.stderr);
          const result = await shell.exec(command);
          assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""], command);
          assert.deepEqual(await readFuseFile(shell.fs, "/out"), new TextEncoder().encode(expected), command);
          assert.equal((await statFusePath(shell.fs, "/out")).type, "file");
          assert.deepEqual(await readFuseFile(shell.fs, "/regular"), new TextEncoder().encode("PAYLOAD"));
          assert.equal(await readlinkFusePath(shell.fs, "/null-link"), "/dev/null");
          assert.deepEqual(await statFusePath(shell.fs, "/dev/null"), device);
          if (existing && command === "cp -b /dev/null out") {
            assert.deepEqual(await readFuseFile(shell.fs, "/out~"), new TextEncoder().encode("KEEP"));
          }
        }
      }
    } finally {
      await shell.dispose();
    }
  });

  test(`cp bounds device input before changing destinations (forceNative=${forceNative})`, async () => {
    const shell = new RustWasmBash({cwd: "/", forceNative, limits: {maxInputBytes: 8}});
    shell.mountDevices();
    try {
      for (const flags of ["", "-b", "--remove-destination"]) {
        const setup = await shell.exec("printf KEEP > out; printf BACKUP > out~");
        assert.equal(setup.exitCode, 0, setup.stderr);
        await assert.rejects(shell.exec(`cp ${flags} /dev/urandom out`), {name: "ShellLimitError", limit: "maxInputBytes"});
        assert.deepEqual(await readFuseFile(shell.fs, "/out"), new TextEncoder().encode("KEEP"));
        assert.deepEqual(await readFuseFile(shell.fs, "/out~"), new TextEncoder().encode("BACKUP"));
        const retry = await shell.exec(`cp ${flags} /dev/null out`);
        assert.deepEqual([retry.exitCode, retry.stderr], [0, ""]);
        assert.deepEqual(await readFuseFile(shell.fs, "/out"), new Uint8Array());
      }
    } finally {
      await shell.dispose();
    }
  });
}


test("cp releases finite and failed character streams before publishing", {skip: !WebAssembly.Suspending}, async () => {
  const memory = createMemoryFuseFileSystem();
  const devices = createDeviceFuseFileSystem(memory);
  const handles = new Set();
  let opened = 0, input = new Uint8Array(), readError = false;
  const fs = new Proxy(devices, {get(target, key) {
    if (key === "open") return async (ino, options, ...rest) => {
      const handle = await target.open(ino, options, ...rest);
      if (options.special === "character") { handles.add(handle); opened++; }
      return handle;
    };
    if (key === "read") return async (ino, handle, offset, size, ...rest) => {
      if (handles.has(handle)) {
        if (readError) throw new Error("device read failed");
        return input.slice(Number(offset), Number(offset) + size);
      }
      return target.read(ino, handle, offset, size, ...rest);
    };
    if (key === "release") return async (ino, handle, ...rest) => {
      await target.release(ino, handle, ...rest);
      handles.delete(handle);
    };
    const value = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  const shell = new RustWasmBash({fs, cwd: "/", forceNative: true, deviceView: "provided", limits: {maxInputBytes: 8}});
  try {
    for (const flags of ["", "-b", "--remove-destination"]) {
      for (const payload of ["", "finite", "too large", null]) {
        input = new TextEncoder().encode(payload ?? "");
        readError = payload === null;
        await writeFuseFile(memory, "/out", new TextEncoder().encode("KEEP"));
        await writeFuseFile(memory, "/out~", new TextEncoder().encode("BACKUP"));
        const before = opened;
        const invocation = shell.exec(`cp ${flags} /dev/null /out`);
        if (input.length > 8) {
          await assert.rejects(invocation, {name: "ShellLimitError", limit: "maxInputBytes"});
        } else {
          const result = await invocation;
          assert.equal(result.exitCode, readError ? 1 : 0, result.stderr);
        }
        assert.equal(opened, before + 1);
        assert.equal(handles.size, 0);
        const success = payload !== null && input.length <= 8;
        assert.deepEqual(await readFuseFile(memory, "/out"), success ? input : new TextEncoder().encode("KEEP"));
        assert.deepEqual(await readFuseFile(memory, "/out~"), new TextEncoder().encode(success && flags === "-b" ? "KEEP" : "BACKUP"));
      }
    }
  } finally {
    await shell.dispose();
    await devices.destroy();
    await memory.destroy();
  }
});
