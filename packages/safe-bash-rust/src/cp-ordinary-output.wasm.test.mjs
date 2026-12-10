import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, createOverlayFuseFileSystem } from "@poe-code/safe-fs";
import {
  mkdirFusePath, readFuseFile, readlinkFusePath, statFusePath,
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
