import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function render(source: string, args: string[] = ["-frames:v", "1"]) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "lavfi", "-i", source,
        ...args, "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally {
    await fs.destroy();
  }
}

// Stable endpoints from FFmpeg's colorspectrum renderer: hue varies across x,
// while black fades spectrum -> black, white fades white -> spectrum, and all
// fades white -> spectrum -> black down y. Interior RGB conversion may round.
for (const [type, top, bottom] of [
  ["black", [255, 0, 0], [0, 0, 0]],
  ["white", [255, 255, 255], [255, 0, 0]],
  ["all", [255, 255, 255], [0, 0, 0]]
] as const) {
  it(`renders colorspectrum type=${type} endpoints and spatial variation`, async () => {
    const bytes = await render(`colorspectrum=type=${type}:s=16x8:r=1:d=1`);
    assert.equal(bytes.length, 16 * 8 * 3);
    assert.deepEqual([...bytes.subarray(0, 3)], top);
    assert.deepEqual([...bytes.subarray(7 * 16 * 3, 7 * 16 * 3 + 3)], bottom);
    assert.notDeepEqual(bytes.subarray(3 * 16 * 3, 3 * 16 * 3 + 3),
      bytes.subarray((3 * 16 + 8) * 3, (3 * 16 + 8) * 3 + 3));
    const pixels = new Set(Array.from({ length: 16 * 8 }, (_, i) =>
      bytes.subarray(i * 3, i * 3 + 3).toString("hex")));
    assert.ok(pixels.size > 16, `expected a spectrum, got ${pixels.size} colors`);
  });
}

it("defaults colorspectrum to the black type", async () => {
  const defaultType = await render("colorspectrum=s=7x5:r=1:d=1");
  assert.deepEqual(defaultType, await render("colorspectrum=type=black:s=7x5:r=1:d=1"));
});

for (const options of ["s=7x5:r=5/2:d=1.3", "size=7x5:rate=5/2:duration=1.3"]) {
  it(`preserves colorspectrum dimensions and frame count for ${options}`, async () => {
    const bytes = await render(`colorspectrum=type=all:${options}`, []);
    const frameSize = 7 * 5 * 3;
    assert.equal(bytes.length, 4 * frameSize);
    for (let frame = 1; frame < 4; frame++) {
      assert.deepEqual(bytes.subarray(frame * frameSize, (frame + 1) * frameSize), bytes.subarray(0, frameSize));
    }
    // Seven hue stops at the middle of an odd-height all spectrum.
    assert.deepEqual([...bytes.subarray(2 * 7 * 3, 3 * 7 * 3)], [
      255, 0, 0, 255, 255, 0, 0, 255, 0, 0, 255, 255,
      0, 0, 255, 255, 0, 255, 255, 0, 0
    ]);
  });
}
