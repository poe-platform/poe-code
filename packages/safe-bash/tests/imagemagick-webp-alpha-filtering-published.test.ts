import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

const width = 80, height = 61;

for (const opaque of [false, true]) {
  test(`bundled ImageMagick honors WebP alpha filtering (opaque=${opaque})`, async () => {
    const pixels = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      pixels.set([x * 3, y * 4, x + y, opaque ? 255 : x % 7 === 0 ? 0 : (x * 5 + y * 11) % 256], (y * width + x) * 4);
    }
    const fs = createMemoryFuseFileSystem();
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const command = createMagickCommand();
    const context = {
      command: "magick", fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: toByteSource(""),
      stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
    };
    try {
      await writeFuseFile(fs, "/in.rgba", pixels);
      const encoded = await command.execute({ ...context, args: [
        "-size", `${width}x${height}`, "-depth", "8", "rgba:/in.rgba", "-quality", "45",
        "-write", "/default.webp",
        ...[0, 1, 2].flatMap(mode => ["-define", `webp:alpha-filtering=${mode}`, "-write", `/${mode}.webp`]),
        "+define", "webp:alpha-filtering", "-write", "/reset.webp",
        "-define", "webp:alpha-filtering=2", "webp:-",
      ] });
      assert.equal(encoded.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      const outputs = await Promise.all([0, 1, 2].map(mode => readFuseFile(fs, `/${mode}.webp`)));
      assert.deepEqual(Buffer.concat(stdout), Buffer.from(outputs[2]!));
      assert.deepEqual(await readFuseFile(fs, "/default.webp"), outputs[1]);
      assert.deepEqual(await readFuseFile(fs, "/reset.webp"), outputs[1]);
      if (opaque) {
        assert.deepEqual(outputs[1], outputs[0]);
        assert.deepEqual(outputs[2], outputs[0]);
      } else {
        assert.notDeepEqual(outputs[2], outputs[0]);
        assert.ok(outputs[2]!.length < outputs[0]!.length, "full filtering compresses predictable alpha");
        assert.ok(outputs[2]!.length <= outputs[1]!.length, "full filtering considers the fast predictor");
      }
      stdout.length = 0;
      const decoded = await command.execute({ ...context, args: [
        "/0.webp", "/1.webp", "/2.webp", "-depth", "8", "rgba:-",
      ] });
      assert.equal(decoded.exitCode, 0, Buffer.concat(stderr).toString());
      const rgba = Buffer.concat(stdout);
      assert.equal(rgba.length, pixels.length * 3);
      for (let frame = 0; frame < 3; frame++) {
        const data = rgba.subarray(frame * pixels.length, (frame + 1) * pixels.length);
        assert.deepEqual(new Uint8Array(data.filter((_, i) => i % 4 === 3)), pixels.filter((_, i) => i % 4 === 3));
        assert.deepEqual(data, rgba.subarray(0, pixels.length), "filtering preserves decoded RGBA");
      }
    } finally { await fs.destroy(); }
  });
}
