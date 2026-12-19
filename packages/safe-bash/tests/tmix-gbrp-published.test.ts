import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function mix(input: Uint8Array, size: string, filter: string) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gbrp",
        "-video_size", size, "-framerate", "4", "-i", "/in", "-vf", filter,
        "-fps_mode", "passthrough", "-pix_fmt", "gbrp", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), Buffer.from(input));
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally {
    await fs.destroy();
  }
}

// FFmpeg vf_mix.c: G/B/R are planes 0/1/2. History starts with three copies
// of the first frame; unselected planes always come from the oldest frame.
const frames = [[10, 50, 150], [30, 90, 210], [90, 30, 60], [210, 150, 30]];
const oldest = [frames[0]!, frames[0]!, frames[0]!, frames[1]!];
const references = [
  ["1 1 1", [[10, 50, 150], [17, 63, 170], [43, 57, 140], [110, 90, 100]]],
  ["1 2 3", [[10, 50, 150], [20, 70, 180], [57, 53, 125], [140, 100, 70]]]
] as const;

for (const [width, height] of [[4, 2], [5, 3]] as const) {
  const encode = (values: readonly (readonly number[])[]) => Buffer.from(values.flatMap(frame =>
    frame.flatMap(value => Array.from({ length: width * height }, (_, pixel) => value + pixel))));
  for (const [weights, mixed] of references) {
    for (const planes of [1, 2, 4, 15]) {
      it(`bundled tmix selects GBR planes=${planes}, weights=${weights}, ${width}x${height}`, async () => {
        const expected = mixed.map((frame, index) => frame.map((value, plane) =>
          planes & (1 << plane) ? value : oldest[index]![plane]!));
        assert.deepEqual(await mix(encode(frames), `${width}x${height}`,
          `tmix=frames=3:weights='${weights}':planes=${planes}`), encode(expected));
      });
    }
  }
}

it("bundled tmix preserves the unselected planes in the seven-frame GBR repro", async () => {
  const input = Buffer.from("075099e22b74bd06367fc8115aa3ec3565aef74089d21b6462abf43d86cf186191da236cb5fe4790c009529be42d76bfbd064f98e12a73bcec357ec71059a2eb1b64adf63f88d11a1861aaf33c85ce174790d9226bb4fd4676bf08519ae32c7573bc054e97e02972a2eb347dc60f58a1d11a63acf53e87d0ce1760a9f23b84cdfd468fd8216ab3fc2c75be075099e22b2972bb044d96df2858a1ea337cc50e5787d01962abf43d86", "hex");
  const expected = Buffer.from("075099e22b74bd06367fc8115aa3ec3565aef74089d21b64448dd67468b14f43367fc8115aa3ec3565aef74089d21b649f3d867ac361559e91da236cb5fe4790c009529be42d76bf4f438cd57367b04eec357ec71059a2eb1b64adf63f88d11a559e3c8579c260544790d9226bb4fd4676bf08519ae32c75b04e428bd47266afa2eb347dc60f58a1d11a63acf53e87d060549d3b8478c15ffd468fd8216ab3fc2c75be075099e22b", "hex");
  assert.deepEqual(await mix(input, "4x2", "tmix=frames=2:weights='1 2':scale=0:planes=1"), expected);
});
