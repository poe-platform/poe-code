import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Stereo PCM16 at 8 kHz: changing levels, independent oscillations, DC offsets,
// and a partial final frame. The selected-left reference is FFmpeg 5.1.4 WASM.
const input = Buffer.alloc(2049 * 4);
for (let i = 0; i < 2049; i++) {
  const amplitude = [1500, 16000, 4000, 24000][Math.floor(i / 513)]!;
  input.writeInt16LE(Math.round(amplitude * Math.sin(i * 0.21) + 400), i * 4);
  input.writeInt16LE(Math.round(amplitude * 0.3 * Math.sin(i * 0.37) - 200), i * 4 + 2);
}

async function run(option: string, graph = false) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const filter = `dynaudnorm=framelen=10:gausssize=3${option}`;
    const result = await createFfmpegCommand().execute({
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
    return output;
  } finally { await fs.destroy(); }
}

test("bundled dynaudnorm channels and h match selected-left normalization", async () => {
  const selected = await run(":channels=FL");
  assert.equal(createHash("sha256").update(selected).digest("hex"),
    "57151a379f0c2d438c9580adae9cef3ea981a98397c34b1e7cf6ba8174b6fd95");
  assert.deepEqual(await run(":h=FL", true), selected);
  let changed = false;
  for (let offset = 0; offset < input.length; offset += 4) {
    changed ||= selected.readInt16LE(offset) !== input.readInt16LE(offset);
    assert.equal(selected.readInt16LE(offset + 2), input.readInt16LE(offset + 2));
  }
  assert.ok(changed, "the selected left channel must be normalized");
});

test("bundled dynaudnorm selection preserves default gains and unselected samples", async () => {
  for (const coupling of ["", ":coupling=0"]) {
    const baseline = await run(coupling);
    assert.notDeepEqual(baseline, input);
    assert.deepEqual(await run(`${coupling}:channels=all`), baseline);
    const right = await run(`${coupling}:channels=FR`);
    let changed = false;
    for (let offset = 0; offset < input.length; offset += 4) {
      assert.equal(right.readInt16LE(offset), input.readInt16LE(offset));
      assert.equal(right.readInt16LE(offset + 2), baseline.readInt16LE(offset + 2));
      changed ||= right.readInt16LE(offset + 2) !== input.readInt16LE(offset + 2);
    }
    assert.ok(changed, "the selected right channel must be normalized");
  }
  assert.deepEqual(await run(":channels=FC"), input);
});
