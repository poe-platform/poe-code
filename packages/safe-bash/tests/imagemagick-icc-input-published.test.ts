import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

// ImageMagick 7.1.2-35: ICC input is a white 1x1 carrier with unchanged profile bytes.
const profile = readFileSync(new URL("./fixtures/imagemagick-srgb.icc", import.meta.url));

test("bundled ImageMagick reads ICC carrier images and exports exact profile bytes", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createMagickCommand();
  let stderr = "";
  const context = { command: "magick", fs, cwd: "/", env: {}, stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("file output must not write stdout"); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    signal: AbortSignal.timeout(10000) };
  try {
    await writeFuseFile(fs, "/sample.icc", profile);
    for (const args of [
      ["ICC:sample.icc", "-format", "%m:%wx%h:%[profiles]", "info:out.meta"],
      ["ICC:sample.icc", "-depth", "8", "rgba:out.raw"],
      ["ICC:sample.icc", "ICC:out.bin"],
      ["xc:red", "-profile", "sample.icc", "-depth", "8", "rgba:control.raw"],
    ]) {
      const result = await command.execute({ ...context, args });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
    }
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.meta")), "ICC:1x1:icc");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), Buffer.from("ffffffff", "hex"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.bin")), profile);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/control.raw")), Buffer.from("ff0000ff", "hex"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/sample.icc")), profile);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(),
      ["control.raw", "out.bin", "out.meta", "out.raw", "sample.icc"]);
  } finally { await fs.destroy(); }
});

for (const limit of ["maxInputBytes", "maxFileBytes"] as const) {
  test(`bundled ICC carriers honor ${limit} without replacing the destination`, async () => {
    const fs = createMemoryFuseFileSystem();
    const original = Uint8Array.of(42);
    let stderr = "";
    try {
      await writeFuseFile(fs, "/sample.icc", profile);
      await writeFuseFile(fs, "/out.bin", original);
      const result = await createMagickCommand({ limits: { [limit]: profile.length - 1 } }).execute({
        command: "magick", args: ["ICC:sample.icc", "ICC:out.bin"], fs, cwd: "/", env: {},
        stdin: (async function* () {})(), signal: AbortSignal.timeout(10000),
        stdout: { async write() { assert.fail("file output must not write stdout"); } },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 1, stderr);
      assert.ok(stderr.includes(limit === "maxInputBytes" ? "input limit exceeded" : "file write limit exceeded"), stderr);
      assert.deepEqual(await readFuseFile(fs, "/out.bin"), original);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/sample.icc")), profile);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["out.bin", "sample.icc"]);
    } finally { await fs.destroy(); }
  });
}
