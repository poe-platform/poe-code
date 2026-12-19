import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { parseFilterExpression } from "./filter-expression.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 output for three 16x12 yuv444p frames, bytes (17*i+11)%256.
const cases = [
  [
    "drawgrid=x=w/2:y=2:w=6:h=4:t=1:c=red",
    "1b9f87e8520aeaeeceb4b44347b7aef8b49a4637be6c22088be52b9518366a5a"
  ],
  [
    "drawgrid=x=h/2:y=2:w=6:h=4:t=1:c=red",
    "12666e642eac3c4c0d52c0d956cb3f40d2f64a587737e2c2cfb9c61f3de9407c"
  ],
  [
    "drawgrid=x=1:y=2:w=t+1:h=4:t=1:c=red",
    "5e263b4a8d60d3845ce6962efaddc77f57c064b727bf624400a6547d441ac1d1"
  ],
  [
    "drawbox=x=w/2:y=2:w=6:h=4:t=1:c=red",
    "f11ea5b09a73407c5afff0b251dfeb01c65bc98d6119d63d4966d2ac935dac45"
  ],
  [
    "drawbox=x=h/2:y=2:w=6:h=4:t=1:c=red",
    "ad56508e016a71a6f0a4e9b06b404a53695786008258e6a628895852fba0c4ae"
  ],
  [
    "drawbox=x=1:y=2:w=t+1:h=4:t=1:c=red",
    "ea7669bf753670f43b3977ab95fa1f44e8ab9e1802009b809968f8ab28dbf5e9"
  ]
] as const;

for (const [filter, expected] of cases) {
  it(`${filter} resolves later geometry parameters across three frames`, async () => {
    const volume = Volume.fromJSON({
      "/in": Buffer.from(Array.from({ length: 16 * 12 * 3 * 3 }, (_, i) => (17 * i + 11) % 256))
    });
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", "16x12",
        "-framerate", "4", "-i", "/in", "-vf", filter, "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, 16 * 12 * 3 * 3);
    assert.equal(createHash("sha256").update(output).digest("hex"), expected);
  });
}

for (const filter of ["drawbox", "drawgrid"]) {
  it(`${filter} allows unresolved function arguments until a later geometry pass`, () => {
    assert.ok(Number.isNaN(parseFilterExpression("abs(w)/2", filter, { w: NaN })));
    assert.equal(parseFilterExpression("abs(w)/2", filter, { w: 6 }), 3);
  });

  for (const geometry of ["x=y:y=x:w=6:h=4:t=1", "x=1:y=2:w=h:h=w:t=1", "x=1:y=2:w=6:h=4:t=t", "x=1/0:y=2:w=6:h=4:t=1"]) {
    it(`${filter} rejects unresolved or infinite geometry ${geometry} without overwriting output`, async () => {
      const volume = Volume.fromJSON({ "/in": Buffer.alloc(16 * 12 * 3), "/out": "original" });
      const errors: Uint8Array[] = [];
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg",
        args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", "16x12",
          "-i", "/in", "-vf", `${filter}=${geometry}`, "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
      }, volume);
      assert.notEqual(result.exitCode, 0);
      assert.ok(Buffer.concat(errors).toString().includes(`${filter}: invalid`));
      assert.equal(volume.readFileSync("/out", "utf8"), "original");
    });
  }
}
