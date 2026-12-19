import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

const width = 80, height = 61;
const ramp = new Uint8Array(width * height * 4);
for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
  ramp.set([x * 255 / 79, y * 255 / 60, (x / 79 + y / 60) * 127.5, 255], (y * width + x) * 4);
}

// Recorded RGBA hashes for the RGB ramp, decoded with the integer IDCT.
const expected = {
  90: {
    slow: "515a0a13f5fe50f29f1b001e2836c11d184151e89e566c8f16536e96b6b6cff8",
    fast: "73d5d5f4118d12f41922899fa5c47d3fec079e090384217ad536002ee915bc39",
    float: "e801bec41579775be7025fe987de66f6f73be45be4189cbb7050eca3ce31f6d3",
  },
  91: {
    slow: "c1b449e05800720c06657c83131c6cbb0d3f5636f234f5dfcc331017be3b6eab",
    fast: "efbdc38e7f4fc06d707249f4ec2199f2d8f0ca31322a49c35ca096bb271b289d",
    float: "54591f2f5c342709db7ed9833f61fb0f1d08fc312f3f5ad3a63eba1f46ffb2b7",
  },
};

for (const quality of [90, 91] as const) {
  test(`bundled ImageMagick honors JPEG DCT defines and resets at quality ${quality}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const command = createMagickCommand();
    const context = {
      command: "magick", fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: toByteSource(quality === 90 ? ramp : ""),
      stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
    };
    try {
      await writeFuseFile(fs, "/ramp.rgba", ramp);
      const methods = ["integer", "float", "fastest", "ifast", "islow", "default", "IsLoW", "DeFaUlT"];
      const result = await command.execute({ ...context, args: [
        "-size", `${width}x${height}`, "-depth", "8", quality === 90 ? "rgba:-" : "rgba:/ramp.rgba",
        "-quality", String(quality), "-write", "/implicit.jpg",
        ...methods.flatMap(method => ["-define", `jpeg:dct-method=${method}`, "-write", `/${method}.jpg`]),
        "+define", "jpeg:dct-method", "-write", "/reset.jpg",
        "-define", `jpeg:dct-method=${quality === 90 ? "islow" : "default"}`, "jpeg:-",
      ] });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      assert.deepEqual(Buffer.concat(stdout), Buffer.from(await readFuseFile(fs, "/islow.jpg")));
      assert.deepEqual(await readFuseFile(fs, "/reset.jpg"), await readFuseFile(fs, "/implicit.jpg"));
      assert.deepEqual(await readFuseFile(fs, "/ramp.rgba"), ramp);

      stdout.length = 0;
      const names = ["implicit", ...methods, "reset"];
      const decoded = await command.execute({ ...context, stdin: toByteSource(""), args: [
        "-define", "jpeg:dct-method=islow", ...names.map(name => `/${name}.jpg`), "-depth", "8", "rgba:-",
      ] });
      assert.equal(decoded.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      const pixels = Buffer.concat(stdout);
      assert.equal(pixels.length, names.length * ramp.length);
      for (const [index, name] of names.entries()) {
        const implicit = ["implicit", "reset"].includes(name);
        const mode = name === "float" ? "float" : ["ifast", "fastest"].includes(name) || implicit && quality === 90 ? "fast" : "slow";
        assert.equal(createHash("sha256").update(pixels.subarray(index * ramp.length, (index + 1) * ramp.length)).digest("hex"), expected[quality][mode], name);
      }
    } finally { await fs.destroy(); }
  });
}
