import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";
import { Shell } from "../../src/shell/index.js";
import { sipsCommands } from "../../src/commands/sips/index.js";

it("resamples the entire 16-bit grayscale plane through the pinned sips plugin", async () => {
  const data16 = Uint16Array.from({ length: 16 * 12 * 4 }, (_, index) => index % 4 === 3 ? 65535 : Math.floor(index / 4) * 337);
  const input = encodeImage({ width: 16, height: 12, format: "png", space: "b-w", channels: 1, depth: "ushort", density: 72,
    hasAlpha: false, data16, data: Uint8Array.from(data16, value => Math.round(value / 257)) }, {}).data;
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.png", input);
  const shell = new Shell({ fs }).use(sipsCommands());
  try {
    for (const [width, height] of [[8, 6], [32, 24]] as const) {
      assert.partialDeepStrictEqual(await shell.exec(`sips -z ${height} ${width} /in.png --out /out.png`), { exitCode: 0, stderr: "" });
      const output = decodeImage(await readFuseFile(fs, "/out.png"));
      assert.partialDeepStrictEqual(output, { width, height, depth: "ushort", channels: 1 });
      assert.equal(output.data16!.length, width * height * 4);
      assert.ok(output.data16![0]! < 4000);
      assert.ok(output.data16![(width * height - 1) * 4]! > 58000);
    }
    assert.deepEqual(await readFuseFile(fs, "/in.png"), input);
  } finally { await shell.dispose(); }
});
