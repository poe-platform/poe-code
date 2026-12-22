import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-adrc-release.json" with { type: "json" };

test("bundled adrc reduces negative gain sooner with a shorter release", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from(fixture.input, "base64"));
  const energies: number[][] = [];
  for (const { filter, pcm } of fixture.outputs) {
    let stderr = "";
    let reserved = 0;
    let peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-af", filter, "-c:a", "pcm_s16le", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const actual = Buffer.from(await readFuseFile(fs, "/out"));
    // Recorded FFmpeg 7.0.2: 512 stereo frames, transfer=p-6, release=100/5 ms.
    const expected = Buffer.from(pcm, "base64");
    assert.equal(actual.length, 512 * 4);
    assert.equal(actual.length, expected.length);
    const energy = [0, 0];
    for (let i = 0; i < actual.length; i += 2) {
      const sample = actual.readInt16LE(i);
      assert.ok(Math.abs(sample - expected.readInt16LE(i)) <= 1, `${filter}: sample ${i / 2}`);
      energy[(i / 2) % 2]! += sample * sample;
    }
    energies.push(energy);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  }
  for (let channel = 0; channel < 2; channel++) {
    assert.ok(energies[1]![channel]! < energies[0]![channel]!, `channel ${channel}: faster release attenuates sooner`);
  }
});
