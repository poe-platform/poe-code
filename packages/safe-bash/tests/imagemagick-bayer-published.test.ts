import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { Shell } from "../src/shell/index.js";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: RGGB mosaic, averaged green samples and native resize.
const mosaic = Buffer.from("00f222d8cb91b1cb888aaa70637949b3", "hex");
const rgba = Buffer.from("00e390ff04dba0ff15cebdff1fc7ceff20c689ff2abe99ff3bb1b7ff45aac7ff65917dff6f8a8dff807dabff8a75bbff8b7476ff956d87ffa660a4ffaf58b4ff", "hex");

for (const coder of ["BAYER", "BAYERA"]) {
  for (const depth of [8, 16]) {
    test(`bundled ${coder} reads depth ${depth} mosaics through Shell`, async () => {
      const fs = createMemoryFuseFileSystem();
      const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
      const input = depth === 8 ? mosaic : Buffer.from([...mosaic].flatMap(sample => [sample, sample]));
      try {
        await writeFuseFile(fs, "/in.png", input);
        const result = await shell.exec(`magick -size 4x4 -depth ${depth} ${coder}:/in.png -format '%wx%h|%[opaque]' -write info: -depth 8 RGBA:/out.raw`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, "4x4|True");
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), rgba);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.png")), input);
      } finally { await shell.dispose(); await fs.destroy(); }
    });
  }
}

test("bundled raw RGBA input remains byte exact", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  // Includes transparent and partially opaque pixels, independently of the Bayer output.
  const input = Uint8Array.of(0, 255, 0, 255, 17, 242, 29, 128, 34, 229, 58, 0, 51, 216, 87, 64);
  try {
    await writeFuseFile(fs, "/in.png", input);
    const result = await shell.exec("magick -size 2x2 -depth 8 RGBA:/in.png RGBA:/out.raw");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/out.raw"), input);
  } finally { await shell.dispose(); await fs.destroy(); }
});

for (const { name, input, options, limits, error } of [
  { name: "incomplete depth 8", input: mosaic.subarray(0, 15), options: "-depth 8", limits: {}, error: "end-of-file" },
  { name: "incomplete depth 16", input: Buffer.from([...mosaic].flatMap(sample => [sample, sample])).subarray(0, 31), options: "-depth 16", limits: {}, error: "end-of-file" },
  { name: "zero storage", input: mosaic, options: "-depth 8 -limit memory 0 -limit map 0 -limit disk 0", limits: {}, error: "cache" },
  { name: "pixel width budget", input: mosaic, options: "-depth 8 -limit width 3", limits: {}, error: "limit" },
  { name: "execution deadline", input: mosaic, options: "-depth 8", limits: { timeoutMs: 1 }, error: "deadline" },
  { name: "input budget", input: mosaic, options: "-depth 8", limits: { maxInputBytes: 15 }, error: "input limit" },
  { name: "output budget", input: mosaic, options: "-depth 8", limits: { maxFileBytes: 63 }, error: "limit" },
  { name: "work budget", input: mosaic, options: "-depth 8", limits: { maxOperations: 1 }, error: "operation limit" },
]) {
  test(`bundled Bayer rejects ${name} without publishing output`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands({ limits }));
    try {
      await writeFuseFile(fs, "/in.png", input);
      const result = await shell.exec(`magick -size 4x4 ${options} BAYER:/in.png -depth 8 RGBA:/out.raw`);
      assert.notEqual(result.exitCode, 0);
      assert.ok(result.stderr.toLowerCase().includes(error), result.stderr);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["in.png"]);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.png")), input);
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}

for (const refusal of ["cancel", "work"] as const) {
  test(`bundled Bayer discards staged pixels and releases memory on ${refusal}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const reason = new Error(refusal), original = Uint8Array.of(42);
    let written = false, reserved = 0, peak = 0;
    try {
      await writeFuseFile(fs, "/in.png", mosaic);
      await writeFuseFile(fs, "/out.raw", original);
      await assert.rejects(async () => createMagickCommand().execute({
        command: "magick",
        ...createCommandArguments(["-size", "4x4", "-depth", "8", "BAYER:/in.png", "-write", "RGBA:/out.raw", "-print", "decoded", "null:"]),
        fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: controller.signal,
        stdout: { async write() { written = true; if (refusal === "cancel") controller.abort(reason); } },
        stderr: { async write() {} },
        checkBudget() { if (written && refusal === "work") throw reason; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes; peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } },
      }), error => error === reason);
      assert.ok(written);
      assert.ok(peak > 0);
      assert.equal(reserved, 0);
      assert.deepEqual(await readFuseFile(fs, "/out.raw"), original);
    } finally { await fs.destroy(); }
  });
}
