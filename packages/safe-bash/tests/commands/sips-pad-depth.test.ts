import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";
import { Shell } from "../../src/shell/index.js";
import { sipsCommands } from "../../src/commands/sips/index.js";

it("pads 16-bit grayscale through the published sips plugin without shifting samples", async () => {
  const data16 = Uint16Array.from({ length: 16 * 12 * 4 }, (_, index) => index % 4 === 3 ? 65535 : Math.floor(index / 4) * 337);
  const input = encodeImage({ width: 16, height: 12, format: "png", space: "b-w", channels: 1, depth: "ushort", density: 72,
    hasAlpha: false, data16, data: Uint8Array.from(data16, value => Math.round(value / 257)) }, {}).data;
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.png", input);
  const shell = new Shell({ fs }).use(sipsCommands());
  try {
    assert.partialDeepStrictEqual(await shell.exec("sips -p 16 20 --padColor FFFFFF /in.png --out /out.png"), { exitCode: 0, stderr: "" });
    const output = decodeImage(await readFuseFile(fs, "/out.png"));
    assert.partialDeepStrictEqual(output, { width: 20, height: 16, depth: "ushort" });
    const expected = new Uint16Array(20 * 16 * 4).fill(65535);
    for (let y = 0; y < 12; y++) expected.set(data16.subarray(y * 64, (y + 1) * 64), ((y + 2) * 20 + 2) * 4);
    assert.deepEqual(output.data16, expected);
    assert.deepEqual(await readFuseFile(fs, "/in.png"), input);
  } finally { await shell.dispose(); }
});
