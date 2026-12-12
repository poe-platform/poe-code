import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";
import { createFfmpegCommand } from "./index.js";

const colors = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]];
const images = colors.map(color => encodeImage({
  width: 16, height: 16, channels: 4,
  data: Uint8Array.from({ length: 16 * 16 * 4 }, (_, i) => color[i % 4]!),
  format: "png", space: "srgb", depth: "uchar", density: 72, hasAlpha: true
}, { format: "png" }).data);

// FFmpeg n9.0.2-39-g7adfbe40dc-20261031 confirmed every frame
// boundary and RGBA color in these expectations.
for (const fps of [25, 2]) {
  for (const [range, expected] of [
    [[], colors],
    [["-t", String(2 / fps)], colors.slice(0, 2)],
    [["-ss", String(1 / fps)], colors.slice(1)],
    [["-ss", String(1 / fps), "-t", String(1 / fps)], colors.slice(1, 2)]
  ] as const) {
    it(`image sequence at ${fps} fps retains colors for ${range.join(" ") || "untrimmed output"}`, async () => {
      const volume = new Volume();
      images.forEach((bytes, i) => volume.writeFileSync(`/f0${i}.png`, bytes));
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: [...(fps === 25 ? [] : ["-framerate", String(fps)]), "-i", "/f%02d.png", ...range, "/o%02d.png"],
        cwd: "/", env: {}, signal: new AbortController().signal,

        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      const names = expected.map((_, i) => `o0${i + 1}.png`);
      assert.deepEqual(volume.readdirSync("/"), ["f00.png", "f01.png", "f02.png", ...names]);
      const pixels = names.map(name => [...decodeImage(volume.readFileSync(`/${name}`) as Buffer).data.slice(0, 4)]);
      assert.deepEqual(pixels, expected);
    });
  }
}
