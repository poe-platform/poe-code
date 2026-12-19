import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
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
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
    const filter = `dynaudnorm=framelen=10:gausssize=3${option}`;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]),
        "-f", "s16le", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { result, stderr, bytes: Buffer.from(await readFuseFile(fs, "/out")) };
  } finally { await fs.destroy(); }
}

// Recorded FFmpeg 5.1.4 WASM output for changing stereo levels and a partial final frame.
for (const [option, graph] of [[":altboundary=1", false], [":b=1", true]] as const) {
  test(`bundled dynaudnorm ${option} matches alternative boundary gains`, async () => {
    const { result, stderr, bytes } = await run(option, graph);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(bytes.length, 8196);
    assert.equal(createHash("sha256").update(bytes).digest("hex"),
      "0f621f7b6bc18391daa5d42a8822cf1e758029b4100aaffff15af23f6fd42833");
  });
}

test("bundled dynaudnorm keeps default boundaries when disabled and changes both ends when enabled", async () => {
  const baseline = await run("");
  assert.equal(baseline.result.exitCode, 0, baseline.stderr);
  for (const option of [":altboundary=0", ":b=off"]) {
    const disabled = await run(option);
    assert.equal(disabled.result.exitCode, 0, disabled.stderr);
    assert.deepEqual(disabled.bytes, baseline.bytes);
  }
  const enabled = await run(":altboundary=true");
  assert.equal(enabled.result.exitCode, 0, enabled.stderr);
  assert.notDeepEqual(enabled.bytes.subarray(0, 320), baseline.bytes.subarray(0, 320));
  assert.notDeepEqual(enabled.bytes.subarray(-320), baseline.bytes.subarray(-320));
});

test("bundled dynaudnorm rejects invalid boundary settings without replacing output", async () => {
  for (const option of [":altboundary=2", ":b=invalid"]) {
    const { result, stderr, bytes } = await run(option);
    assert.notEqual(result.exitCode, 0, stderr);
    assert.ok(stderr.includes("dynaudnorm"), stderr);
    assert.equal(bytes.toString(), "KEEP");
  }
});
