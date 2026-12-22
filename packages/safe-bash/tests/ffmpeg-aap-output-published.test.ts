import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-aap-output.json" with { type: "json" };

// Recorded FFmpeg 7.0.2: stereo PCM16 at 8 kHz, 256 frames.
test("bundled aap emits the recorded pre-update prediction and complementary residual", async t => {
  const outputs: Buffer[] = [];
  for (const [mode, expectedHex] of [["e", fixture.predictionHex], ["o", fixture.residualHex]]) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    await writeFuseFile(fs, "/in1", Buffer.from(fixture.desiredHex, "hex"));
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in1",
        "-filter_complex", `[0:a][1:a]aap=order=4:out_mode=${mode}[out]`,
        "-map", "[out]", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 512 * 2);
    assert.equal(output.toString("hex"), expectedHex, `out_mode=${mode}`);
    assert.equal(Buffer.from(await readFuseFile(fs, "/in")).toString("hex"), fixture.inputHex);
    assert.equal(Buffer.from(await readFuseFile(fs, "/in1")).toString("hex"), fixture.desiredHex);
    assert.ok(checks > 1, "meters processing");
    assert.ok(peak > 0, "reserves runtime memory");
    assert.equal(reserved, 0, "releases runtime memory");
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
