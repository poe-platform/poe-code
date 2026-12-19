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

it("keeps PNG16 low bits through odd centered crops and padding in the published plugin", async () => {
  const data16 = Uint16Array.from({ length: 10 * 10 * 4 }, (_, index) => {
    const pixel = Math.floor(index / 4);
    return [2570 * (pixel % 10) + 101, 2570 * Math.floor(pixel / 10) + 101, 12951, 65535][index % 4]!;
  });
  const input = encodeImage({ width: 10, height: 10, format: "png", space: "rgb16", channels: 3, depth: "ushort", density: 72,
    hasAlpha: false, data16, data: Uint8Array.from(data16, value => Math.round(value / 257)) }, {}).data;
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(sipsCommands());
  try {
    await writeFuseFile(fs, "/in.png", input);
    assert.partialDeepStrictEqual(await shell.exec("sips -c 5 5 /in.png --out /crop.png; sips -p 13 13 /in.png --out /pad.png"), { exitCode: 0, stderr: "" });
    const crop = decodeImage(await readFuseFile(fs, "/crop.png"));
    assert.partialDeepStrictEqual(crop, { width: 5, height: 5, depth: "ushort" });
    assert.deepEqual(crop.data16!.slice(0, 4), Uint16Array.of(6526, 6526, 12951, 65535));
    const pad = decodeImage(await readFuseFile(fs, "/pad.png"));
    assert.partialDeepStrictEqual(pad, { width: 13, height: 13, depth: "ushort" });
    const center = (6 * 13 + 6) * 4;
    assert.deepEqual(pad.data16!.slice(center, center + 4), Uint16Array.of(11666, 11666, 12951, 65535));
    assert.deepEqual(await readFuseFile(fs, "/in.png"), input);
  } finally { await shell.dispose(); }
});
