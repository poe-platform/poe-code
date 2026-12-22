import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import fixture from "./fixtures/aap-projection.json" with { type: "json" };
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2: 256 stereo PCM16 frames at 8 kHz, default mu/delta.
it("aap three-row projection matches both recorded stereo channels", async () => {
  const outputs: Buffer[] = [];
  for (const { projection, expectedHex } of fixture.cases) {
    const volume = Volume.fromJSON({
      "/in": Buffer.from(fixture.inputHex, "hex"),
      "/in1": Buffer.from(fixture.desiredHex, "hex")
    });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in1",
        "-filter_complex", `[0:a][1:a]aap=order=4:projection=${projection}[out]`,
        "-map", "[out]", "-f", "s16le", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.toString("hex"), expectedHex);
    outputs.push(output);
  }
  const changes = [0, 0];
  let peak = 0;
  for (let i = 0; i < 512; i++) {
    const difference = Math.abs(outputs[0]!.readInt16LE(i * 2) - outputs[1]!.readInt16LE(i * 2));
    if (difference) changes[i % 2]!++;
    peak = Math.max(peak, difference);
  }
  assert.ok(changes.every(count => count > 0));
  assert.equal(changes[0]! + changes[1]!, 308);
  assert.equal(peak, 6);
});
