import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { renderSmptebars } from "./smptebars.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Complete Y, U, V plane hashes recorded with FFmpeg 7.0.2 and an explicit
// lavfi format=yuv444p constraint, four frames at 15/2 fps with SAR 3/2.
const cases = [
  [32, 24, ["044aad26dfb99da47ffc34794050fb74503f282029517966f5b8d36081920e7e", "c2e85d67c0f10c1ad1c53f75163bf7c611ce8686a4ff1edd3274fe1e1bce0b8e", "e3ba74f01b8153a72659dd49cba8d7bbb38f78077723f6aebee795374615deb8"]],
  [80, 48, ["142ebb3a6f3d2c61338e04a538e110da924bf07f1df1397701a955831b18c3aa", "72b07a3fa2b46bf1e7cd69f174a625c05a7f4bba44fc3cf541366ed66d2ea6bc", "d785c0d89547d314e0e43dd9cc55f5a500d9bfc10f3980c177230de9b5b31cf0"]],
  [160, 96, ["42b89c1cae7e91e7e7b3c24557a8dfb9478cb9321fbd439cfb68eaf979cc0da1", "c1888a3958615bb38b2b93e25d99468c77a469803a32ec3a0f80ed11b70cdf51", "d0a5b06caca6826f4d4f4ea0083f25d5280140e0719f9dc465b9f63a987ad20e"]]
] as const;

for (const [width, height, hashes] of cases) {
  it(`draws native SMPTE YUV444 planes at ${width}x${height}`, async () => {
    const { result, stderr, output } = await render(width, height);
    assert.equal(result.exitCode, 0, stderr);
    const planeSize = width * height;
    assert.equal(output.length, planeSize * 3 * 4);
    for (let frame = 0; frame < 4; frame++) {
      for (let plane = 0; plane < 3; plane++) {
        const start = (frame * 3 + plane) * planeSize;
        assert.equal(createHash("sha256").update(output.subarray(start, start + planeSize)).digest("hex"),
          hashes[plane], `frame ${frame}, plane ${plane}`);
      }
    }
  });
}

it("negotiates named pix_fmts and retains SMPTE frame rate and sample aspect ratio", async () => {
  const { result, stderr, output } = await render(32, 24, "pix_fmts=yuv444p", "yuv4mpegpipe");
  assert.equal(result.exitCode, 0, stderr);
  const headerEnd = output.indexOf(10) + 1;
  const header = output.subarray(0, headerEnd).toString();
  assert.ok(header.includes("F15:2"), header);
  assert.ok(header.includes("A3:2"), header);
  assert.ok(header.includes("C444"), header);
  const frameSize = 32 * 24 * 3;
  assert.equal(output.length, headerEnd + 4 * (6 + frameSize));
  for (let frame = 0; frame < 4; frame++) {
    const start = headerEnd + frame * (6 + frameSize);
    assert.equal(output.subarray(start, start + 6).toString(), "FRAME\n");
    assert.equal(createHash("sha256").update(output.subarray(start + 6, start + 6 + 32 * 24)).digest("hex"), cases[0][2][0]);
  }
});

it("charges full-resolution chroma and preview buffers before drawing", () => {
  const bytes = 32 * 24 * 7;
  assert.throws(() => renderSmptebars(32, 24, new MediaBudgetTracker({ maxMemoryBytes: bytes - 1 }), "yuv444p").next(),
    { limitName: "maxMemoryBytes" });
  const budget = new MediaBudgetTracker({ maxMemoryBytes: bytes });
  const drawing = renderSmptebars(32, 24, budget, "yuv444p");
  let step = drawing.next();
  assert.equal(step.done, false, "drawing yields for cancellation checks");
  while (!step.done) step = drawing.next();
  assert.equal(step.value.native!.pixels.length + step.value.data.length, bytes);
  assert.equal(budget.getStats().peakMemoryBytes, bytes);
});

async function render(width: number, height: number, format = "yuv444p", container = "rawvideo") {
  const volume = Volume.fromJSON({});
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-v", "info", "-f", "lavfi", "-i",
      `smptebars=size=${width}x${height}:rate=15/2:duration=0.45:sar=3/2,format=${format}`,
      "-frames:v", "16", "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", container, "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, output: volume.readFileSync("/out") as Buffer };
}
