import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Complete stereo PCM16 outputs recorded with FFmpeg 7.0.2.
for (const [filterSize, reset, expected] of [
  [0, true, "0000000000000000000000004d010000000000002b020000000000000903130600000000e803d00701000100e803d00701000100e803d00701000100e803d00701000100e803d00701000100e803d00701000100e803d00701000100e803d00701000100e803d007"],
  [32, false, "deffecff000000000a0143009a0200007c033aff780300009803e003e803d0071b04e108e803d007c6034007e803d007ff032a08e803d007d9039407e803d007f203f907e803d007e103b407e803d007ec03e307e803d007e503c307e803d007e903d807e803d007"]
] as const) {
  for (const explicitTimeBase of [false, true]) {
    it(`resampling delayed audio updates the trim/fade clock (size=${filterSize}, reset=${reset}, explicit=${explicitTimeBase})`, async () => {
      const input = Buffer.alloc(32 * 4);
      for (let frame = 0; frame < 32; frame++) {
        input.writeInt16LE(1000, frame * 4);
        input.writeInt16LE(2000, frame * 4 + 2);
      }
      const volume = Volume.fromJSON({ "/in": input });
      const filter = [
        "asetnsamples=n=7:p=0", "adelay=3S|5S",
        `aresample=16000:osf=s16:filter_size=${filterSize}`,
        ...(explicitTimeBase ? ["asettb=1/16000"] : []),
        "atrim=start_sample=3:end_sample=29",
        ...(reset ? ["asetpts=PTS-STARTPTS"] : []),
        "afade=t=in:ss=0:ns=9"
      ].join(",");
      const errors: Uint8Array[] = [];
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg",
        args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
          "-af", filter, "-f", "s16le", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.deepEqual(volume.readFileSync("/out"), Buffer.from(expected, "hex"));
    });
  }
}
