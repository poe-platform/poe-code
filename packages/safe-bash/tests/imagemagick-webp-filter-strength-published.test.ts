import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

for (const alpha of [false, true]) {
  test(`bundled WebP filters neighboring blocks with alpha=${alpha}`, async () => {
    const width = 80, height = 61, pixels = new Uint8Array(width * height * 4);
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
        "-size", `${width}x${height}`, "-depth", "8", "rgba:/blocks.rgba", "-quality", "45",
        "-write", "/default.webp",
        "-define", "webp:filter-strength=0", "-write", "/zero.webp",
        "-define", "webp:filter-strength=100", "-write", "/full.webp",
        "+define", "webp:filter-strength", "-write", "/reset.webp",
        "-define", "webp:filter-strength=100", "webp:-",
      ] });
      assert.equal(encoded.exitCode, 0, Buffer.concat(stderr).toString());
      const zero = await readFuseFile(fs, "/zero.webp"), full = await readFuseFile(fs, "/full.webp");
      assert.notDeepEqual(full, zero);
      assert.deepEqual(await readFuseFile(fs, "/reset.webp"), await readFuseFile(fs, "/default.webp"));
      assert.deepEqual(Buffer.concat(stdout), Buffer.from(full), "buffered stdout and retained output agree");
      stdout.length = 0;
      const decoded = await command.execute({ ...context, args: ["/zero.webp", "/full.webp", "-depth", "8", "rgba:-"] });
      assert.equal(decoded.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      const rgba = Buffer.concat(stdout);
      assert.equal(rgba.length, pixels.length * 2);
      const boundary = (data: Uint8Array) => data.filter((_, i) => i % 4 !== 3 && [15, 16].includes(Math.floor(i / 4) % width));
      assert.notDeepEqual(boundary(rgba.subarray(0, pixels.length)), boundary(rgba.subarray(pixels.length)));
      for (let frame = 0; frame < 2; frame++) for (let i = 3; i < pixels.length; i += 4)
        assert.equal(rgba[frame * pixels.length + i], pixels[i], "alpha remains exact");
    } finally { await fs.destroy(); }
  });
}
