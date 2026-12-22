import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-acrossover-order.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: 129 mono PCM16 samples at 8 kHz, split at 500 Hz.
for (const packetized of [false, true]) {
  test(`bundled acrossover preserves eighth-order section histories${packetized ? " across 32-sample frames" : ""}`, async t => {
    const outputs: Buffer[] = [];
    for (const { graph, expectedHex } of fixture.outputs) {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(fixture.inputHex, "hex");
      await writeFuseFile(fs, "/in", input);
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
          "-filter_complex", packetized ? graph.replace("[0:a]", "[0:a]asetnsamples=n=32:p=0,") : graph,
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
      assert.equal(output.length, 129 * 2);
      assert.equal(output.toString("hex"), expectedHex);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 1);
      assert.ok(peak > 0);
      assert.equal(reserved, 0);
      outputs.push(output);
    }
    const eighth = outputs[0]!, fourth = outputs[1]!;
    assert.deepEqual([0, 2, 4].map(offset => eighth.readInt16LE(offset)), [0, 0, 0]);
    assert.deepEqual([0, 2, 4].map(offset => fourth.readInt16LE(offset)), [-3, -24, -90]);
    let peakDifference = 0;
    for (let offset = 0; offset < eighth.length; offset += 2) {
      peakDifference = Math.max(peakDifference, Math.abs(eighth.readInt16LE(offset) - fourth.readInt16LE(offset)));
    }
    assert.equal(peakDifference, 893);
  });
}
