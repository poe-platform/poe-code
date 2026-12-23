import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";
import reference from "./fixtures/imagemagick/mpo.json" with { type: "json" };

// Two distinct 3x3 JPEGs with an independently authored little-endian MPF APP2
// index. ImageMagick 7.1.2-35 Q16-HDRI exposes only the first picture, even for [1].
// These recorded pixels and labels cover recognition, not full multi-picture decoding.
for (const [input, format, rgba] of [
  ["/pair.mpo", "MPO", reference.firstRgba],
  ["MPO:/pair.mpo", "MPO", reference.firstRgba],
  ["/pair.mpo[0]", "MPO", reference.firstRgba],
  ["/pair.mpo[1]", "MPO", reference.firstRgba],
  ["/plain.jpg", "JPEG", reference.firstRgba],
  ["/second.jpg", "JPEG", reference.secondRgba],
] as const) {
  test(`bundled ImageMagick preserves the recorded MPO/JPEG identity and pixels: ${input}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const [path, hex] of Object.entries(reference.inputs)) {
      await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
    }
    let stdout = "", stderr = "";
    const result = await createMagickCommand().execute({
      command: "magick",
      args: [input, "-depth", "8", "-write", "RGBA:/out.raw", "-format", "%m:%w,%h:%s;", "info:/out.meta"],
      fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: AbortSignal.timeout(5000),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, "");
    assert.equal(stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex"), rgba);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.meta")), `${format}:3,3:0;`);
    for (const [path, hex] of Object.entries(reference.inputs)) {
      assert.equal(Buffer.from(await readFuseFile(fs, path)).toString("hex"), hex);
    }
  });
}
