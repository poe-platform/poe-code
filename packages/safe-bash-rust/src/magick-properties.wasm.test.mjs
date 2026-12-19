import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createRustWasmBash } from "../dist/index.js";

test("native WASM assigns, replaces and removes encoded image properties", async () => {
  const bash = await createRustWasmBash({ forceNative: true, cwd: "/" });
  try {
    const pixels = Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0, 0, 255, 255, 255, 0, 255]);
    const original = Buffer.concat([Buffer.from("P6\n3 2\n255\n"), pixels]);
    await writeFuseFile(bash.fs, "/grid.ppm", original);
    for (const [command, expected] of [
      ["magick grid.ppm -set comment audit out.png", ""],
      ["identify -format '%[comment]' out.png", "audit"],
      ["magick out.png -set comment '-help' replaced.png", ""],
      ["identify -format '%[comment]' replaced.png", "-help"],
      ["magick replaced.png +set comment removed.png", ""],
      ["identify -format '%[comment]' removed.png", ""],
      ["magick grid.ppm -set comment audit -format '%[comment]' info:", "audit"],
    ]) {
      const result = await bash.exec(command);
      assert.equal(result.exitCode, 0, `${command}: ${result.stderr}`);
      assert.equal(result.stdout, expected, command);
    }
    const raw = await bash.exec("magick removed.png -depth 8 rgb:-");
    assert.equal(raw.exitCode, 0, raw.stderr);
    assert.deepEqual(raw.stdoutBytes, new Uint8Array(pixels));
    assert.deepEqual(await readFuseFile(bash.fs, "/grid.ppm"), new Uint8Array(original));
  } finally { await bash.dispose(); }
});
