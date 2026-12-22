import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import fixture from "./fixtures/arls-prediction.json" with { type: "json" };
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

it("arls emits the recorded pre-update prediction and complementary residual", async () => {
  // Recorded FFmpeg 7.0.2, stereo PCM16 at 8 kHz; repeated runs agreed exactly.
  const outputs: Buffer[] = [];
  for (const [mode, expectedHex] of [["e", fixture.predictionHex], ["o", fixture.residualHex]]) {
    const volume = Volume.fromJSON({
      "/in": Buffer.from(fixture.inputHex, "hex"),
      "/in1": Buffer.from(fixture.desiredHex, "hex")
    });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in1",
        "-filter_complex", `[0:a][1:a]arls=order=4:out_mode=${mode}[out]`,
        "-map", "[out]", "-f", "s16le", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.toString("hex"), expectedHex, `out_mode=${mode}`);
    outputs.push(output);
  }
  const [prediction, residual] = outputs;
  assert.equal(prediction!.readInt16LE(0), 0);
  assert.equal(prediction!.readInt16LE(2), 0);
  const desired = Buffer.from(fixture.desiredHex, "hex");
  for (let offset = 0; offset < desired.length; offset += 2) {
    assert.equal(prediction!.readInt16LE(offset) + residual!.readInt16LE(offset),
      desired.readInt16LE(offset), `scalar sample ${offset / 2}`);
  }
});
