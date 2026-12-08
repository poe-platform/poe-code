import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";
import { createFfmpegCommand } from "./index.js";

const characters = ["A", "é", "😀", "😀x", "ax"];
for (const [bracket, selected] of [
  ["?", [1]],
  ["??", [5, 2]],
  ["????", [3]],
  ["😀*", [3, 4]],
  ["é*", [2]],
  ["[é]?", [2]],
  ["[!A]", []],
  ["*", [1, 5, 2, 3, 4]]
] as const) {
  it(`image2 glob matches UTF-8 bytes in ${bracket}`, async () => {
    const volume = new Volume();
    characters.forEach((character, i) => volume.writeFileSync(`/f${character}.png`, encodeImage({
      width: 2, height: 2, channels: 4,
      data: Uint8Array.from({ length: 16 }, (_, channel) => [i + 1, 0, 0, 255][channel % 4]!),
      format: "png", space: "srgb", depth: "uchar", density: 72, hasAlpha: true
    }, { format: "png" }).data));
    const pixels: number[] = [];
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-f", "image2", "-pattern_type", "glob", "-i", `/f${bracket}.png`, "/out%02d.png"],
      cwd: "/", env: { LC_ALL: "C" }, signal: new AbortController().signal,

      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    } as never, volume, memory => observeFiles(memory, { write(_path, bytes) {
          pixels.push(decodeImage(bytes).data[0]!);

        } }));
    assert.equal(result.exitCode, selected!.length ? 0 : 234, Buffer.concat(errors).toString());
    assert.deepEqual(pixels, selected);
  });
}
