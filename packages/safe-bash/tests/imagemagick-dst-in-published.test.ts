import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createConvertCommand } from "../src/commands/imagemagick/index.js";

// Independently encoded 1x1 PNGs: colored destination, transparent colored source.
const fixtures = [
  { depth: 8,
    base: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOILj/fAAAE9AIiZp2TMwAAAABJRU5ErkJggg==",
    top: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNYtGYVAwAF5QH5XdN44QAAAABJRU5ErkJggg==" },
  { depth: 16,
    base: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABEAYAAABPhRjKAAAAEUlEQVR4nGOIjiuvPX+joREAEfMEVlrrubwAAAAASUVORK5CYII=",
    top: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABEAYAAABPhRjKAAAAEUlEQVR4nGNYtHTNplWbGRgAFd8EA2z/EgIAAAAASUVORK5CYII=" },
];

for (const { depth, base, top } of fixtures)
for (const alphaOff of [false, true]) {
  test(`bundled DstIn clears overlapping RGB at depth ${depth}, alpha off=${alphaOff}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const errors: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, "/base.png", Buffer.from(base, "base64"));
      await writeFuseFile(fs, "/top.png", Buffer.from(top, "base64"));
      const result = await createConvertCommand().execute({
        command: "convert", args: ["/base.png", "/top.png", "-compose", "DstIn", "-composite",
          ...(alphaOff ? ["-alpha", "off"] : []), "-depth", String(depth), "rgba:/out.raw"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } },
      });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.equal(Buffer.concat(errors).toString(), "");
      const expected = new Uint8Array(4 * depth / 8);
      if (alphaOff) expected.fill(255, 3 * depth / 8);
      assert.deepEqual(await readFuseFile(fs, "/out.raw"), expected);
    } finally {
      await fs.destroy();
    }
  });
}
