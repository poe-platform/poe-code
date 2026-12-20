import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { extractStereoColumns } from "./stereo3d-columns.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 5.1.4 outputs: two 4x4 frames, alternating columns, 5 fps.
const fixtures = [
  {
    pixelFormat: "rgb24",
    input: "111c2718232e1f2a3526313c242f3a2b3641323d4839444f37424d3e495445505b4c57624a5560515c6758636e5f6a75404b5647525d4e596455606b535e695a6570616c7768737e66717c6d7883747f8a7b869179848f808b9687929d8e99a4",
    eyes: [
      {
        bytes: "111c271f2a35242f3a323d4837424d45505b4a556058636e404b564e5964535e69616c7766717c747f8a79848f87929d",
        checksums: [996279796, 1920338524]
      },
      {
        bytes: "18232e26313c2b364139444f3e49544c5762515c675f6a7547525d55606b5a657068737e6d78837b8691808b968e99a4",
        checksums: [1133905564, 2057964292]
      }
    ]
  },
  {
    pixelFormat: "gbrp",
    input: "1c232a312f363d4442495057555c636a272e353c3a41484f4d545b6260676e7511181f26242b3239373e454c4a51585f4b5259605e656c7371787f86848b9299565d646b6970777e7c838a918f969da440474e55535a6168666d747b7980878e",
    eyes: [
      {
        bytes: "1c2a2f3d4250556327353a484d5b606e111f243237454a584b595e6c717f8492566469777c8a8f9d404e536166747987",
        checksums: [1214383604, 2138442332]
      },
      {
        bytes: "2331364449575c6a2e3c414f5462677518262b393e4c515f5260657378868b995d6b707e839196a447555a686d7b808e",
        checksums: [1352009372, 2276068100]
      }
    ]
  }
] as const;

for (const { pixelFormat, input, eyes } of fixtures) {
  for (const order of ["icl", "icr"]) {
    for (const eye of ["ml", "mr"]) {
      for (const format of ["rawvideo", "framecrc"]) {
        it(`stereo3d ${order}:${eye} preserves ${pixelFormat} samples and timing in ${format}`, async () => {
          const volume = Volume.fromJSON({ "/in": Buffer.from(input, "hex") });
          let stderr = "";
          const result = await executeWithVolume(createFfmpegCommand({ limits: {
            maxCpuMs: 1000, maxMemoryBytes: 65536, maxFrames: 32, maxPixelsPerFrame: 64,
            maxInputBytes: 4096, maxOutputBytes: 4096, maxDurationSeconds: 4
          } }), {
            args: ["-hide_banner", "-nostats", "-v", "info", "-f", "rawvideo", "-pix_fmt", pixelFormat,
              "-s", "4x4", "-r", "5", "-i", "/in", "-vf",
              format === "rawvideo" ? `stereo3d=in=${order}:out=${eye}` : `stereo3d=${order}:${eye}`,
              "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", format, "/out"],
            command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
          }, volume);
          assert.equal(result.exitCode, 0, stderr);
          const expected = eyes[(order === "icl") === (eye === "ml") ? 0 : 1];
          const output = volume.readFileSync("/out") as Buffer;
          if (format === "rawvideo") {
            assert.deepEqual(output, Buffer.from(expected.bytes, "hex"));
          } else {
            const lines = output.toString().trim().split("\n");
            assert.ok(lines.includes("#dimensions 0: 2x4"), output.toString());
            assert.ok(lines.includes("#tb 0: 1/5"), output.toString());
            assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number)),
              expected.checksums.map((checksum, index) => [0, index, index, 1, 24, checksum]));
          }
        });
      }
    }
  }
}

for (const [width, memory, filter, error] of [
  [4, 240, "null", ""],
  [4, 240, "stereo3d=icl:ml", "maxMemoryBytes"],
  [3, 65536, "stereo3d=icr:mr", "input width must be even"],
  [4, 65536, "stereo3d=icl:abl", "stereo3d:"],
  [4, 65536, "stereo3d=icr:ml:extra", "stereo3d:"]
] as const) {
  it(`${filter} with width ${width} and memory ${memory} ${error || "succeeds"}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.alloc(width * 4 * 3), "/out": "keep" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: { maxMemoryBytes: memory } }), {
      args: ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${width}x4`,
        "-r", "5", "-i", "/in", "-vf", filter, "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, error ? 1 : 0, stderr);
    if (error) {
      assert.ok(stderr.includes(error), stderr);
      assert.equal(volume.readFileSync("/out", "utf8"), "keep");
    }
  });
}

it("preserves native planes and accounts for their allocation without changing the source", async () => {
  const data = Uint8Array.from({ length: 32 }, (_, i) => i);
  const pixels = Uint8Array.from({ length: 24 }, (_, i) => i);
  const frame = { data, width: 4, height: 2, ptsSeconds: 0.2, durationSeconds: 0.2, keyframe: true,
    native: { pixels, rgba: data, format: 5, width: 4, height: 2, colorspace: 1, fullRange: 0 } };
  const before = structuredClone(frame);
  const result = await extractStereoColumns(frame, 1, new MediaBudgetTracker());
  assert.deepEqual(result.native?.pixels, Uint8Array.of(1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23));
  assert.equal(result.native?.rgba, result.data);
  assert.equal(result.width, 2);
  assert.equal(result.native?.width, 2);
  assert.equal(result.ptsSeconds, frame.ptsSeconds);
  assert.equal(result.durationSeconds, frame.durationSeconds);
  await assert.rejects(extractStereoColumns(frame, 0, new MediaBudgetTracker({ maxMemoryBytes: 27 })),
    /maxMemoryBytes/);
  const controller = new AbortController();
  const reason = new Error("stop column extraction");
  const pending = extractStereoColumns(frame, 0, new MediaBudgetTracker(), controller.signal);
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
  assert.deepEqual(frame, before);
});
