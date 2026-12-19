import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

for (const alpha of [false, true]) for (const quality of [45, 75]) {
  test(`bundled WebP selects automatic filtering (alpha=${alpha}, quality=${quality})`, async () => {
    const width = alpha ? 40 : 80, height = alpha ? 31 : 61;
    const pixels = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const value = 30 + x * 2 + (y % 16 < 8 ? 15 : 0);
      pixels.set([value, value, value, alpha ? (x * 7 + y * 11) % 256 : 255], (y * width + x) * 4);
    }
    const fs = createMemoryFuseFileSystem(), command = createMagickCommand();
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const context = {
      command: "magick", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
      stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
    };
    try {
      await writeFuseFile(fs, "/blocks.rgba", pixels);
      const encoded = await command.execute({ ...context, args: [
        "-size", `${width}x${height}`, "-depth", "8", "rgba:/blocks.rgba", "-quality", String(quality),
        "-write", "/default.webp",
        "-define", "webp:auto-filter=true", "-write", "/auto.webp",
        "-define", "webp:auto-filter=false", "-write", "/fixed.webp",
        "-define", "webp:auto-filter=true", "+define", "webp:auto-filter", "-write", "/reset.webp",
        "-define", "webp:auto-filter=true", "webp:-",
      ] });
      assert.equal(encoded.exitCode, 0, Buffer.concat(stderr).toString());
      const baseline = await readFuseFile(fs, "/default.webp"), automatic = await readFuseFile(fs, "/auto.webp");
      assert.notDeepEqual(automatic, baseline, "automatic deblocking must affect compression");
      assert.deepEqual(await readFuseFile(fs, "/fixed.webp"), baseline);
      assert.deepEqual(await readFuseFile(fs, "/reset.webp"), baseline);
      assert.deepEqual(Buffer.concat(stdout), Buffer.from(automatic), "buffered stdout and retained output agree");
      stdout.length = 0;
      const decoded = await command.execute({ ...context, args: ["/default.webp", "/auto.webp", "-depth", "8", "rgba:-"] });
      assert.equal(decoded.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      const rgba = Buffer.concat(stdout);
      assert.equal(rgba.length, pixels.length * 2);
      assert.notDeepEqual(rgba.subarray(0, pixels.length), rgba.subarray(pixels.length), "filtering must affect decoded pixels");
      for (let frame = 0; frame < 2; frame++) for (let i = 3; i < pixels.length; i += 4)
        assert.equal(rgba[frame * pixels.length + i], pixels[i], "alpha remains exact");
      assert.deepEqual(await readFuseFile(fs, "/blocks.rgba"), pixels);
    } finally { await fs.destroy(); }
  });
}
