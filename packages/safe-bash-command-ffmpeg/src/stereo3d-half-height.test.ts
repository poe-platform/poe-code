import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 5.1.4 results, also checked against n7.0.2.
for (const [pixelFormat, input, eyes] of [
  [
    "rgb24",
    "111c2718232e1f2a3526313c242f3a2b3641323d4839444f37424d3e495445505b4c57624a5560515c6758636e5f6a7536414c3d4853444f5a4b566149545f505b6657626d5e69745c6772636e796a7580717c876f7a8576818c7d8893848f9a5b6671626d7869747f707b866e798475808b7c8792838e99818c9788939e8f9aa596a1ac949faa9ba6b1a2adb8a9b4bf808b9687929d8e99a495a0ab939ea99aa5b0a1acb7a8b3bea6b1bcadb8c3b4bfcabbc6d1b9c4cfc0cbd6c7d2ddced9e4",
    [
      [
        "111c2718232e1f2a3526313c242f3a2b3641323d4839444f36414c3d4853444f5a4b566149545f505b6657626d5e69745b6671626d7869747f707b866e798475808b7c8792838e99808b9687929d8e99a495a0ab939ea99aa5b0a1acb7a8b3be",
        [
          801244288,
          1528694776,
          2256145264,
          2983595752
        ]
      ],
      [
        "37424d3e495445505b4c57624a5560515c6758636e5f6a755c6772636e796a7580717c876f7a8576818c7d8893848f9a818c9788939e8f9aa596a1ac949faa9ba6b1a2adb8a9b4bfa6b1bcadb8c3b4bfcabbc6d1b9c4cfc0cbd6c7d2ddced9e4",
        [
          1548355600,
          2275806088,
          3003256576,
          3730707064
        ]
      ]
    ]
  ],
  [
    "gbrp",
    "1c232a312f363d4442495057555c636a272e353c3a41484f4d545b6260676e7511181f26242b3239373e454c4a51585f41484f56545b6269676e757c7a81888f4c535a615f666d7472798087858c939a363d444b4950575e5c636a716f767d84666d747b7980878e8c939aa19fa6adb471787f86848b9299979ea5acaab1b8bf5b6269706e757c8381888f96949ba2a98b9299a09ea5acb3b1b8bfc6c4cbd2d9969da4aba9b0b7bebcc3cad1cfd6dde480878e95939aa1a8a6adb4bbb9c0c7ce",
    [
      [
        "1c232a312f363d44272e353c3a41484f11181f26242b323941484f56545b62694c535a615f666d74363d444b4950575e666d747b7980878e71787f86848b92995b6269706e757c838b9299a09ea5acb3969da4aba9b0b7be80878e95939aa1a8",
        [
          946209920,
          1673660408,
          2401110896,
          3128561384
        ]
      ],
      [
        "42495057555c636a4d545b6260676e75373e454c4a51585f676e757c7a81888f72798087858c939a5c636a716f767d848c939aa19fa6adb4979ea5acaab1b8bf81888f96949ba2a9b1b8bfc6c4cbd2d9bcc3cad1cfd6dde4a6adb4bbb9c0c7ce",
        [
          1693321232,
          2420771720,
          3148222208,
          3875672696
        ]
      ]
    ]
  ]
] as const) {
  for (const order of ["ab2l", "ab2r"]) {
    for (const eye of ["ml", "mr"]) {
      for (const [format, sar] of [["rawvideo", undefined], ["framecrc", undefined], ["framecrc", "1"], ["framecrc", "3/2"]] as const) {
        it(`stereo3d ${order}:${eye} preserves ${pixelFormat} samples, timing and SAR ${sar} in ${format}`, async () => {
          const [expected, checksums] = eyes[(order === "ab2l") === (eye === "ml") ? 0 : 1];
          const volume = Volume.fromJSON({ "/in": Buffer.from(input, "hex") });
          let stderr = "";
          const result = await executeWithVolume(createFfmpegCommand({ limits: {
            maxCpuMs: 1000, maxMemoryBytes: 65536, maxFrames: 32, maxPixelsPerFrame: 64,
            maxInputBytes: 4096, maxOutputBytes: 4096, maxDurationSeconds: 4
          } }), {
            args: ["-hide_banner", "-nostats", "-v", "info", "-f", "rawvideo", "-pix_fmt", pixelFormat,
              "-s", "4x4", "-r", "4", "-i", "/in", "-vf",
              (sar ? `setsar=${sar},` : "") + (format === "rawvideo" ? `stereo3d=in=${order}:out=${eye}` : `stereo3d=${order}:${eye}`) + ",showinfo=0",
              "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", format, "/out"],
            command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
          }, volume);
          assert.equal(result.exitCode, 0, stderr);
          const outputSar = sar === "3/2" ? "3/4" : sar === "1" ? "1/2" : "0/2";
          for (let frame = 0; frame < 4; frame++) {
            assert.ok(stderr.includes(`n:${frame} pts:${frame} pts_time:${frame / 4} duration:1 duration_time:0.25`), stderr);
          }
          assert.ok(stderr.includes(`sar:${outputSar} s:4x2`), stderr);
          const output = volume.readFileSync("/out") as Buffer;
          if (format === "rawvideo") {
            assert.deepEqual(output, Buffer.from(expected, "hex"));
          } else {
            const lines = output.toString().trim().split("\n");
            assert.ok(lines.includes("#dimensions 0: 4x2"), output.toString());
            assert.ok(lines.includes("#tb 0: 1/4"), output.toString());
            assert.ok(lines.includes(`#sar 0: ${outputSar}`), output.toString());
            assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number)),
              checksums.map((checksum, index) => [0, index, index, 1, 24, checksum]));
          }
        });
      }
    }
  }
}

for (const [width, height, memory, filter, error] of [
  [3, 4, 65536, "stereo3d=ab2r:mr", ""],
  [4, 3, 65536, "stereo3d=ab2l:ml", "input height must be even"],
  [4, 4, 65536, "stereo3d=ab2l:abl", "supported conversions"],
  [4, 4, 240, "null", ""],
  [4, 4, 240, "stereo3d=ab2l:ml", "maxMemoryBytes"]
] as const) {
  it(`${filter} with ${width}x${height} and memory ${memory}: ${error || "succeeds"}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.alloc(width * height * 3, 7), "/out": "keep" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: { maxMemoryBytes: memory } }), {
      args: ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${width}x${height}`,
        "-r", "5", "-i", "/in", "-vf", filter, "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, error ? 1 : 0, stderr);
    if (error) {
      assert.ok(stderr.includes(error), stderr);
      assert.equal(volume.readFileSync("/out", "utf8"), "keep");
    } else {
      assert.deepEqual(volume.readFileSync("/out"), Buffer.alloc(width * height * 3 / (filter === "null" ? 1 : 2), 7));
    }
  });
}

it("cancels half-height extraction before replacing output", async t => {
  const volume = Volume.fromJSON({ "/in": Buffer.alloc(4 * 4 * 3), "/out": "keep" });
  const controller = new AbortController();
  const reason = new Error("cancel half-height extraction");
  const recordFrame = MediaBudgetTracker.prototype.recordFrame;
  t.mock.method(MediaBudgetTracker.prototype, "recordFrame", function (this: MediaBudgetTracker, width: number, height: number) {
    recordFrame.call(this, width, height);
    if (width === 4 && height === 2) controller.abort(reason);
  });
  await assert.rejects(executeWithVolume(createFfmpegCommand(), {
    args: ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "4x4",
      "-r", "5", "-i", "/in", "-vf", "stereo3d=ab2r:mr", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  }, volume), reason);
  assert.equal(volume.readFileSync("/out", "utf8"), "keep");
});
