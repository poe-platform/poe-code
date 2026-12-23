import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: IPTC 2:5="Tulip", 2:120="Local red".
const profile = Buffer.from("1c0205000554756c69701c027800094c6f63616c20726564", "hex");

test("bundled ImageMagick reads IPTC as a white metadata carrier and preserves its bytes", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createMagickCommand();
  let stderr = "";
  const context = { command: "magick", fs, cwd: "/", env: {}, stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("file output must not write stdout"); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    signal: AbortSignal.timeout(10000) };
  try {
    await writeFuseFile(fs, "/meta.iptc", profile);
    for (const args of [
      ["IPTC:meta.iptc", "-format", "%m:%wx%h:%[profiles]", "info:out.meta"],
      ["IPTC:meta.iptc", "-depth", "8", "rgba:out.raw"],
      ["IPTC:meta.iptc", "IPTC:out.bin"],
    ]) {
      const result = await command.execute({ ...context, args });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
    }
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.meta")), "IPTC:1x1:iptc");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), Buffer.from("ffffffff", "hex"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.bin")), profile);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/meta.iptc")), profile);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(),
      ["meta.iptc", "out.bin", "out.meta", "out.raw"]);
  } finally { await fs.destroy(); }
});

test("bundled IPTC carriers honor input and output byte limits without replacing files", async () => {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("KEEP");
  try {
    await writeFuseFile(fs, "/meta.iptc", profile);
    await writeFuseFile(fs, "/out.bin", original);
    for (const limits of [{ maxInputBytes: profile.length - 1 }, { maxFileBytes: profile.length - 1 }]) {
      let stderr = "";
      const result = await createMagickCommand({ limits }).execute({
        command: "magick", args: ["IPTC:meta.iptc", "IPTC:out.bin"], fs, cwd: "/", env: {},
        stdin: (async function* () {})(), signal: AbortSignal.timeout(10000),
        stdout: { async write() { assert.fail("file output must not write stdout"); } },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 1, stderr);
      assert.ok(stderr.includes("limit"), stderr);
      assert.deepEqual(await readFuseFile(fs, "/out.bin"), original);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/meta.iptc")), profile);
    }
  } finally { await fs.destroy(); }
});
