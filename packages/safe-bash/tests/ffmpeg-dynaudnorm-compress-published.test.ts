import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function run(option: string, graph = false) {
  const input = Buffer.alloc(2049 * 4);
  for (let i = 0; i < 2049; i++) {
    const amplitude = [1500, 16000, 4000, 24000][Math.floor(i / 513)]!;
    input.writeInt16LE(Math.round(amplitude * Math.sin(i * 0.21) + 400), i * 4);
    input.writeInt16LE(Math.round(amplitude * 0.3 * Math.sin(i * 0.37) - 200), i * 4 + 2);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out", new TextEncoder().encode("keep"));
    const filter = `dynaudnorm=framelen=10:gausssize=3${option}`;
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      fs,
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]),
        "-f", "s16le", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { ...result, stderr, pcm: Buffer.from(await readFuseFile(fs, "/out")) };
  } finally { await fs.destroy(); }
}

// FFmpeg 8.0.1 WASM: changing stereo levels, DC offsets, unequal channel
// amplitudes, and a partial final frame. Modern WASM saturates llrint in
// setup_compress_thresh, so high thresholds differ from FFmpeg 5.1.4 WASM.
for (const [option, graph] of [[":compress=4", false], [":s=4", true], [":s=max-26", false]] as const) {
  it(`bundled dynaudnorm ${option} matches soft-knee PCM (${graph ? "graph" : "simple"})`, async () => {
    const result = await run(option, graph);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.pcm.length, 8196);
    assert.equal(createHash("sha256").update(result.pcm).digest("hex"),
      "51dbf5f77c9efb8e2bd34771de84158ae14658b91a421c3188db60237643ef1a");
  });
}

it("dynaudnorm leaves the baseline unchanged when compression is disabled", async () => {
  const baseline = await run("");
  assert.equal(baseline.exitCode, 0, baseline.stderr);
  for (const option of [":compress=0", ":s=default"]) {
    const result = await run(option);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.pcm, baseline.pcm);
  }
});

it("dynaudnorm rejects invalid compression without replacing output", async () => {
  for (const option of [":compress=-0.01", ":s=30.01", ":s=NaN", ":s=1/0", ":s="]) {
    const result = await run(option);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("dynaudnorm"), result.stderr);
    assert.equal(result.pcm.toString(), "keep");
  }
});
