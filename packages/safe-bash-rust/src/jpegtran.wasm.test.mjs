import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs";
import {RustWasmBash} from "./index.js";
import {createHash} from "node:crypto";
import sharp from "sharp";
import colors from "../../safe-bash-command-jpegtran/src/fixtures/color-interpretation.json" with {type: "json"};

const source = readFileSync(new URL("../../safe-bash-command-jpegtran/src/fixtures/copy-none.jpg", import.meta.url));
const command = "jpegtran -copy all -rotate 90 -perfect -outfile /result.jpg /source.jpg";

test("native WASM jpegtran preserves recorded colors with and without metadata", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const entry of colors) for (const copy of ["none", "all"]) {
      await writeFuseFile(fs, "/source.jpg", Buffer.from(entry.input, "base64"));
      const result = await shell.exec(command.replace("-copy all", `-copy ${copy}`), {fs});
      const label = `${entry.name} ${copy}`;
      assert.equal(result.exitCode, 0, `${label}: ${result.stderr}`);
      assert.equal(result.stderr, "");
      const output = await readFuseFile(fs, "/result.jpg");
      const {data, info} = await sharp(output).pipelineColourspace(entry.colorSpace).toColourspace(entry.colorSpace).raw().toBuffer({resolveWithObject: true});
      const expected = entry.outputs["90"];
      assert.deepEqual([info.width, info.height], [expected.width, expected.height], label);
      assert.equal(createHash("sha256").update(data).digest("hex"), expected.sha256, label);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});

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
