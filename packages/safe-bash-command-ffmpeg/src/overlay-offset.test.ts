import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./overlay-offset-reference.json" with { type: "json" };

// Exact framecrc recordings from FFmpeg 7.0.2, confirmed by two runs and
// an independent pixel-placement model: ten main and five secondary frames at 4 fps.
for (const fixture of reference.cases) {
  it(`overlay ${fixture.offset}/${fixture.kind} preserves relative input timestamps`, async () => {
    const main = Buffer.from(reference.inputHex, "hex");
    const secondary = Buffer.from(reference.secondHex, "hex");
    const volume = Volume.fromJSON({ "/in": main, "/in2": secondary });
    const mainOffset = ["late-main", "shared"].includes(fixture.offset) ? "0.5" : "0";
    const secondaryOffset = fixture.offset === "early" ? "-0.25"
      : ["delayed", "shared"].includes(fixture.offset) ? "0.5" : "0";
    const option = fixture.kind === "pass" ? ":eof_action=pass" : fixture.kind === "norepeat" ? ":repeatlast=0" : "";
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-v", "error", "-itsoffset", mainOffset,
        "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "8x6", "-framerate", "4", "-i", "/in",
        "-itsoffset", secondaryOffset,
        "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "4x3", "-framerate", "4", "-i", "/in2",
        "-filter_complex", `[0:v][1:v]overlay=x=2:y=2:format=rgb${option}[o]`, "-map", "[o]",
        "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-bitexact", "-f", "framecrc", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(volume.readFileSync("/out", "utf8"), fixture.expected);
    assert.deepEqual(volume.readFileSync("/in"), main);
    assert.deepEqual(volume.readFileSync("/in2"), secondary);
  });
}
