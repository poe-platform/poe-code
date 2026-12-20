import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 5.1.4 samples and checksums, also checked against n7.0.2.
for (const [pixelFormat, input, eyes] of [
  [
    "rgb24",
    "111c2718232e1f2a3526313c242f3a2b3641323d4839444f37424d3e495445505b4c57624a5560515c6758636e5f6a7536414c3d4853444f5a4b566149545f505b6657626d5e69745c6772636e796a7580717c876f7a8576818c7d8893848f9a5b6671626d7869747f707b866e798475808b7c8792838e99818c9788939e8f9aa596a1ac949faa9ba6b1a2adb8a9b4bf808b9687929d8e99a495a0ab939ea99aa5b0a1acb7a8b3bea6b1bcadb8c3b4bfcabbc6d1b9c4cfc0cbd6c7d2ddced9e4",
    [
      [
        "111c2718232e242f3a2b364137424d3e49544a5560515c671f2a3526313c323d4839444f45505b4c576258636e5f6a7536414c3d485349545f505b665c6772636e796f7a8576818c444f5a4b566157626d5e69746a7580717c877d8893848f9a5b6671626d786e798475808b818c9788939e949faa9ba6b169747f707b867c8792838e998f9aa596a1aca2adb8a9b4bf808b9687929d939ea99aa5b0a6b1bcadb8c3b9c4cfc0cbd68e99a495a0aba1acb7a8b3beb4bfcabbc6d1c7d2ddced9e4",
        [
          117640336,
          2969244544,
          1526864496,
          84484448
        ]
      ],
      [
        "1f2a3526313c323d4839444f45505b4c576258636e5f6a75111c2718232e242f3a2b364137424d3e49544a5560515c67444f5a4b566157626d5e69746a7580717c877d8893848f9a36414c3d485349545f505b665c6772636e796f7a8576818c69747f707b867c8792838e998f9aa596a1aca2adb8a9b4bf5b6671626d786e798475808b818c9788939e949faa9ba6b18e99a495a0aba1acb7a8b3beb4bfcabbc6d1c7d2ddced9e4808b9687929d939ea99aa5b0a6b1bcadb8c3b9c4cfc0cbd6",
        [
          646122640,
          3497726848,
          2055346800,
          612966752
        ]
      ]
    ]
  ],
  [
    "gbrp",
    "1c232a312f363d4442495057555c636a272e353c3a41484f4d545b6260676e7511181f26242b3239373e454c4a51585f41484f56545b6269676e757c7a81888f4c535a615f666d7472798087858c939a363d444b4950575e5c636a716f767d84666d747b7980878e8c939aa19fa6adb471787f86848b9299979ea5acaab1b8bf5b6269706e757c8381888f96949ba2a98b9299a09ea5acb3b1b8bfc6c4cbd2d9969da4aba9b0b7bebcc3cad1cfd6dde480878e95939aa1a8a6adb4bbb9c0c7ce",
    [
      [
        "1c232f364249555c2a313d445057636a272e3a414d546067353c484f5b626e751118242b373e4a511f263239454c585f4148545b676e7a814f566269757c888f4c535f667279858c5a616d748087939a363d49505c636f76444b575e6a717d84666d79808c939fa6747b878e9aa1adb47178848b979eaab17f869299a5acb8bf5b626e758188949b69707c838f96a2a98b929ea5b1b8c4cb99a0acb3bfc6d2d9969da9b0bcc3cfd6a4abb7becad1dde48087939aa6adb9c08e95a1a8b4bbc7ce",
        [
          811273360,
          3662877568,
          2220497520,
          778117472
        ]
      ],
      [
        "2a313d445057636a1c232f364249555c353c484f5b626e75272e3a414d5460671f263239454c585f1118242b373e4a514f566269757c888f4148545b676e7a815a616d748087939a4c535f667279858c444b575e6a717d84363d49505c636f76747b878e9aa1adb4666d79808c939fa67f869299a5acb8bf7178848b979eaab169707c838f96a2a95b626e758188949b99a0acb3bfc6d2d98b929ea5b1b8c4cba4abb7becad1dde4969da9b0bcc3cfd68e95a1a8b4bbc7ce8087939aa6adb9c0",
        [
          987434128,
          3839038336,
          2396658288,
          954278240
        ]
      ]
    ]
  ]
] as const) {
  for (const [eyeIndex, eye] of ["ab2l", "ab2r"].entries()) {
    for (const [format, prefix, sar] of [["rawvideo", "setsar=1,", ""], ["framecrc", "", "0/1"],
      ["framecrc", "setsar=1,", "2/1"],
      ["framecrc", "setsar=3/2,", "3/1"]] as const) {
      it(`${pixelFormat} ${prefix}stereo3d=sbsl:${eye} preserves samples, timing and SAR in ${format}`, async () => {
        const [expected, checksums] = eyes[eyeIndex]!;
        const volume = Volume.fromJSON({ "/in": Buffer.from(input, "hex") });
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand({ limits: {
          maxCpuMs: 1000, maxMemoryBytes: 65536, maxFrames: 32, maxPixelsPerFrame: 64,
          maxInputBytes: 4096, maxOutputBytes: 4096, maxDurationSeconds: 4
        } }), {
          args: ["-hide_banner", "-nostats", "-v", "info", "-f", "rawvideo", "-pix_fmt", pixelFormat,
            "-s", "4x4", "-r", "4", "-i", "/in", "-vf", prefix +
            (format === "rawvideo" ? `stereo3d=in=sbsl:out=${eye}` : `stereo3d=sbsl:${eye}`),
            "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", format, "/out"],
          command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
        const output = volume.readFileSync("/out") as Buffer;
        if (format === "rawvideo") {
          assert.deepEqual(output, Buffer.from(expected, "hex"));
        } else {
          const lines = output.toString().trim().split("\n");
          assert.deepEqual(lines.filter(line => line.startsWith("#") && !line.startsWith("#software:")), [
            "#tb 0: 1/4", "#media_type 0: video", "#codec_id 0: rawvideo",
            "#dimensions 0: 2x8", `#sar 0: ${sar}`
          ]);
          assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number)),
            checksums.map((checksum, index) => [0, index, index, 1, 48, checksum]));
        }
      });
    }
  }
}

for (const [width, height, memory, filter, error] of [
  [4, 3, 65536, "stereo3d=sbsl:ab2r", ""],
  [3, 4, 65536, "stereo3d=sbsl:ab2l", "input width must be even"],
  [4, 4, 65536, "stereo3d=ab2l:ab2r", "supported conversions"],
  [4, 4, 300, "null", ""],
  [4, 4, 300, "stereo3d=sbsl:ab2l", "maxMemoryBytes"]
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
      assert.deepEqual(volume.readFileSync("/out"), Buffer.alloc(width * height * 3, 7));
    }
  });
}

it("cancels half-height packing before replacing output", async t => {
  const volume = Volume.fromJSON({ "/in": Buffer.alloc(4 * 4 * 3), "/out": "keep" });
  const controller = new AbortController();
  const reason = new Error("cancel half-height packing");
  const recordFrame = MediaBudgetTracker.prototype.recordFrame;
  t.mock.method(MediaBudgetTracker.prototype, "recordFrame", function (this: MediaBudgetTracker, width: number, height: number) {
    recordFrame.call(this, width, height);
    if (width === 2 && height === 8) controller.abort(reason);
  });
  await assert.rejects(executeWithVolume(createFfmpegCommand(), {
    args: ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "4x4",
      "-r", "5", "-i", "/in", "-vf", "stereo3d=sbsl:ab2r", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  }, volume), reason);
  assert.equal(volume.readFileSync("/out", "utf8"), "keep");
});
