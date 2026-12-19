import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Stereo PCM16 at 8 kHz: independent oscillations, DC offsets and four level
// regions, with a partial final normalization frame. Reference: FFmpeg 5.1.4.
const input = Buffer.alloc(2049 * 4);
for (let i = 0; i < 2049; i++) {
  const amplitude = [1500, 16000, 4000, 24000][Math.floor(i / 513)]!;
  input.writeInt16LE(Math.round(Math.sin(i * 0.21) * amplitude + 400), i * 4);
  input.writeInt16LE(Math.round(Math.sin(i * 0.37) * amplitude * 0.3 - 200), i * 4 + 2);
}

test("bundled dynaudnorm corrects stereo DC bias with correctdc and c", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  const command = createFfmpegCommand();
  const outputs: Buffer[] = [];
  for (const [option, graph] of [[":correctdc=1", false], [":c=1", true], ["", false], [":correctdc=0", false], [":c=0", false]] as const) {
    let stderr = "";
    const filter = `dynaudnorm=framelen=10:gausssize=3${option}`;
    const result = await command.execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]),
        "-f", "s16le", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, input.length);
    outputs.push(output);
  }
  assert.equal(createHash("sha256").update(outputs[0]!).digest("hex"),
    "c52e4f0c552bc2cd29e0be4847ea6544243c664906258e602af4c24cba6d423d");
  assert.deepEqual(outputs[1], outputs[0]);
  assert.notDeepEqual(outputs[2], outputs[0]);
  assert.deepEqual(outputs[3], outputs[2]);
  assert.deepEqual(outputs[4], outputs[2]);
});
