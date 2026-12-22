import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "./index.js";
import fixture from "./fixtures/aap-order.json" with { type: "json" };
import predictionFixture from "./fixtures/aap-prediction.json" with { type: "json" };

// Recorded FFmpeg 7.0.2: stereo PCM16 at 8 kHz, 256 frames.
test("aap emits the recorded pre-update prediction and complementary residual", async t => {
  const outputs: Buffer[] = [];
  for (const [mode, expectedHex] of [
    ["e", predictionFixture.predictionHex],
    ["o", fixture.cases.find(recording => recording.order === 4)!.expectedHex]
  ]) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    await writeFuseFile(fs, "/in1", Buffer.from(fixture.desiredHex, "hex"));
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in1",
        "-filter_complex", `[0:a][1:a]aap=order=4:out_mode=${mode}[out]`,
        "-map", "[out]", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 512 * 2);
    assert.equal(output.toString("hex"), expectedHex, `out_mode=${mode}`);
    assert.equal(Buffer.from(await readFuseFile(fs, "/in")).toString("hex"), fixture.inputHex);
    assert.equal(Buffer.from(await readFuseFile(fs, "/in1")).toString("hex"), fixture.desiredHex);
    outputs.push(output);
  }
  const [prediction, residual] = outputs;
  assert.equal(prediction!.readInt16LE(0), 0);
  assert.equal(prediction!.readInt16LE(2), 0);
  assert.ok(prediction!.some(byte => byte !== 0));
  const desired = Buffer.from(fixture.desiredHex, "hex");
  for (let offset = 0; offset < desired.length; offset += 2) {
    assert.equal(prediction!.readInt16LE(offset) + residual!.readInt16LE(offset),
      desired.readInt16LE(offset), `scalar sample ${offset / 2}`);
  }
});
