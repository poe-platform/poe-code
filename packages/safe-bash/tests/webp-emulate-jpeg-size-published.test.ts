import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick applies and resets WebP JPEG-size emulation", async () => {
  const width = 80, height = 61, pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    pixels.set([(x * 17 + y * 7) % 256, (x * 13 + y * 23) % 256,
      (x * 9 + y * 11) % 256, (x * 5 + y * 11) % 256], (y * width + x) * 4);
  }
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const command = createMagickCommand();
  const context = {
    command: "magick", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
  };
  try {
    await writeFuseFile(fs, "/in.rgba", pixels);
    const result = await command.execute({ ...context, args: [
      "-size", `${width}x${height}`, "-depth", "8", "rgba:/in.rgba", "-quality", "45",
      "-write", "/base.webp", "-define", "webp:emulate-jpeg-size=true", "-write", "/emulate.webp",
      "-define", "webp:emulate-jpeg-size=false", "-write", "/false.webp",
      "-define", "webp:emulate-jpeg-size=true", "+define", "webp:emulate-jpeg-size", "-write", "/reset.webp",
      "-define", "webp:emulate-jpeg-size=true", "webp:-",
    ] });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    const base = await readFuseFile(fs, "/base.webp"), emulated = await readFuseFile(fs, "/emulate.webp");
    assert.ok(emulated.length < base.length, "emulation reduces the detailed image's encoded size");
    assert.deepEqual(await readFuseFile(fs, "/false.webp"), base);
    assert.deepEqual(await readFuseFile(fs, "/reset.webp"), base);
    assert.deepEqual(Buffer.concat(stdout), Buffer.from(emulated));
    stdout.length = 0;
    const decoded = await command.execute({ ...context, args: ["/base.webp", "/emulate.webp", "-depth", "8", "rgba:-"] });
    assert.equal(decoded.exitCode, 0, Buffer.concat(stderr).toString());
    const rgba = Buffer.concat(stdout);
    assert.equal(rgba.length, pixels.length * 2);
    assert.notDeepEqual(rgba.subarray(0, pixels.length), rgba.subarray(pixels.length));
    for (const frame of [0, 1]) for (let i = 3; i < pixels.length; i += 4)
      assert.equal(rgba[frame * pixels.length + i], pixels[i], "alpha is preserved");
    assert.equal(Buffer.concat(stderr).toString(), "");
  } finally { await fs.destroy(); }
});
