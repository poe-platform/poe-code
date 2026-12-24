import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs";
import {RustWasmBash} from "./index.js";

const source = readFileSync(new URL("../../safe-bash-command-jpegtran/src/fixtures/copy-none.jpg", import.meta.url));
const command = "jpegtran -copy all -rotate 90 -perfect -outfile /result.jpg /source.jpg";

test("native WASM jpegtran rotates the attached baseline JPEG without a companion", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/source.jpg", source);
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const script of ["command -v jpegtran", "which jpegtran", command]) {
      const result = await shell.exec(script, {fs});
      assert.equal(result.exitCode, 0, result.stderr);
    }
    const output = await readFuseFile(fs, "/result.jpg");
    assert.deepEqual([...output.subarray(0, 2)], [255, 216]);
    const dimensions = await shell.exec("identify -format '%w %h' /result.jpg", {fs});
    assert.deepEqual([dimensions.exitCode, dimensions.stdout], [0, "64 64"]);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});

test("native WASM jpegtran refuses unsupported publication and concurrent destination changes", async () => {
  for (const conflict of [false, true]) {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/source.jpg", source);
    await writeFuseFile(backing, "/result.jpg", new TextEncoder().encode("original"));
    let publications = 0;
    const fs = new Proxy(backing, {get(target, key) {
      if (key === "publish") return conflict ? async (parent, name, bytes, options) => {
        publications++;
        assert.ok(options.expected);
        await writeFuseFile(backing, "/result.jpg", new TextEncoder().encode("concurrent edit"));
        return target.publish(parent, name, bytes, options);
      } : undefined;
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    }});
    const shell = new RustWasmBash({cwd: "/", forceNative: true});
    try {
      const result = await shell.exec(command, {fs});
      assert.equal(result.exitCode, 1, result.stderr);
      assert.ok(result.stderr.startsWith("jpegtran:"), result.stderr);
      assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/result.jpg")), conflict ? "concurrent edit" : "original");
      assert.equal(publications, conflict ? 1 : 0);
      assert.equal(shell._companion, null);
    } finally {await shell.dispose();}
  }
});
