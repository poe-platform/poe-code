import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 5.1.4 WASM preserves these one-frame samples after explicit planar
// floating conversion. The s32 sample includes bits lost by float32 narrowing.
for (const [inputFormat, inputHex, format, expectedHex] of [
  ["f64le", "000000000000703d", "dblp", "000000000000703d"],
  ["f64le", "000000000000703d", "fltp", "000000000000703d"],
  ["s32le", "01000040", "dblp", "000040000000e03f"],
  ["s32le", "01000040", "fltp", "000000000000e03f"],
  ["f64le", "000000000000703d", "s16p", "0000000000000000"]
]) {
  for (const following of ["", ",volume=1:precision=double"]) {
    it(`join retains ${inputFormat} converted to ${format}${following}`, async () => {
      const volume = Volume.fromJSON({});
      volume.writeFileSync("/in", Buffer.from("0000", "hex"));
      volume.writeFileSync("/in1", Buffer.from(inputHex!, "hex"));
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
          "-f", inputFormat!, "-ar", "8000", "-ac", "1", "-i", "/in1", "-filter_complex",
          `[0:a]aformat=sample_fmts=${format}[a];[1:a]aformat=sample_fmts=${format}[b];` +
          `[a][b]join=inputs=2:channel_layout=stereo:map=0.0-FL|1.0-FR${following}[o]`,
          "-map", "[o]", "-f", "f64le", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(volume.readFileSync("/out"), Buffer.from(`0000000000000000${expectedHex}`, "hex"));
    });
  }
}
