import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/lavfi-color-sar.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 framecrc output, including packet checksums.
for (const { args, output } of cases) {
  it(`preserves the supplied SAR for ${args[5]}`, async () => {
    const { result, stderr, volume } = await render(args);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(volume.readFileSync("/out", "utf8"), output);
  });
}

for (const [sar, filter, expected] of [
  ["1/1", "null", "1/1"], ["3/2", "null", "3/2"],
  ["8/6", "setsar=sar*2", "8/3"], ["1.5", "null", "3/2"],
  ["2147483647/2147483647", "null", "2147483647/2147483647"],
  ["2147483648/2147483648", "null", "1/1"], ["(4+4)/6", "null", "4/3"]
] as const) {
  it(`keeps SAR ${sar} arithmetic correct through ${filter}`, async () => {
    const { result, stderr, volume } = await render([
      "-v", "error", "-f", "lavfi", "-i", `color=black:s=8x8:r=4:d=0.5:sar=${sar}`,
      "-vf", filter, "-f", "framecrc", "/out"
    ]);
    assert.equal(result.exitCode, 0, stderr);
    assert.ok(volume.readFileSync("/out", "utf8").toString().split("\n").includes(`#sar 0: ${expected}`));
  });
}

async function render(args: string[]) {
  const volume = Volume.fromJSON({});
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, volume };
}
