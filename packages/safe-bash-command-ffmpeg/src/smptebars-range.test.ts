import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const header = "YUV4MPEG2 W42 H24 F4:1 Ip A2:1 C420jpeg XYSCSS=420JPEG XCOLORRANGE=LIMITED\n";
const outputSize = header.length + 2 * (6 + 42 * 24 * 3 / 2);

it("marks generated SMPTE bars as limited range without changing frames or timing", async () => {
  const { result, bytes, stderr } = await render("smptebars", outputSize);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(bytes.length, outputSize);
  assert.equal(bytes.subarray(0, header.length).toString(), header);
  // Recorded FFmpeg 7.0.2 YUV420P output: two FRAME tags and their Y/U/V planes.
  assert.equal(createHash("sha256").update(bytes.subarray(header.length)).digest("hex"),
    "0cebe967f27bdfe2cb4b7e4791aab1aef2d4784400d46d6add55bc48473eb707");
});

it("counts the generated SMPTE range tag toward the output quota", async () => {
  const { result, bytes, stderr } = await render("smptebars", outputSize - 1);
  assert.equal(result.exitCode, 1);
  assert.ok(stderr.includes("maxOutputBytes"), stderr);
  assert.equal(bytes.length, 0);
});

for (const source of ["color", "testsrc", "testsrc2"]) {
  it(`leaves the unspecified ${source} color range unchanged`, async () => {
    const { result, bytes, stderr } = await render(source, outputSize);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(bytes.subarray(0, bytes.indexOf(10) + 1).toString(),
      "YUV4MPEG2 W42 H24 F4:1 Ip A2:1 C420jpeg XYSCSS=420JPEG\n");
  });
}

async function render(source: string, maxOutputBytes: number) {
  const volume = Volume.fromJSON({});
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes } }), {
    command: "ffmpeg",
    args: ["-v", "error", "-f", "lavfi", "-i", `${source}=s=42x24:r=4:d=0.5:sar=2/1`,
      "-fps_mode", "passthrough", "-pix_fmt", "yuv420p", "-bitexact", "-f", "yuv4mpegpipe", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, bytes: volume.existsSync("/out") ? volume.readFileSync("/out") as Buffer : Buffer.alloc(0) };
}
