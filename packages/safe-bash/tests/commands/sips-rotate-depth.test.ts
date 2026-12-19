import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";
import { Shell } from "../../src/shell/index.js";
import { sipsCommands } from "../../src/commands/sips/index.js";

it("rotates full-depth PNG samples through the pinned sips plugin", async () => {
  const color = [28114, 44562, 61524, 65535];
  const data16 = Uint16Array.from({ length: 40 * 30 * 4 }, (_, index) => color[index % 4]!);
  const input = encodeImage({ width: 40, height: 30, format: "png", space: "rgb16", channels: 3, depth: "ushort", density: 72,
    hasAlpha: false, data16, data: Uint8Array.from(data16, value => Math.round(value / 257)) }, {}).data;
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(sipsCommands());
  try {
    await writeFuseFile(fs, "/in.png", input);
    assert.partialDeepStrictEqual(await shell.exec("sips -r 45 --padColor 000000 /in.png --out /out.png"), { exitCode: 0, stderr: "" });
    const output = decodeImage(await readFuseFile(fs, "/out.png"));
    assert.partialDeepStrictEqual(output, { width: 49, height: 49, depth: "ushort", channels: 3 });
    assert.deepEqual(Array.from(output.data16!.slice(0, 4)), [0, 0, 0, 65535]);
    const center = (24 * 49 + 24) * 4;
    assert.deepEqual(Array.from(output.data16!.slice(center, center + 4)), color);
    assert.deepEqual(await readFuseFile(fs, "/in.png"), input);
  } finally { await shell.dispose(); }
});
