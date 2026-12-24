import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, type FfmpegLimits } from "../src/commands/ffmpeg/index.js";

async function render(components: string, limits?: Partial<FfmpegLimits>) {
  const input = Uint8Array.from({ length: 8 * 6 * 4 }, (_, i) => (29 * i + 17 * Math.floor(i / 5)) % 256);
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand(limits ? { limits } : {}).execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgba",
        "-video_size", "8x6", "-framerate", "4", "-i", "/in", "-vf",
        `datascope=size=192x128${components}`, "-frames:v", "1", "-pix_fmt", "rgba", "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    return { ...result, stderr, output: await readFuseFile(fs, "/out") };
  } finally { await fs.destroy(); }
}

// Complete FFmpeg 5.1.4 (@ffmpeg/core 0.12.10) WASM recordings of one RGBA frame.
// The default includes alpha in 20x48 cells; masks compact only selected readouts.
for (const [components, hash] of [
  ["", "a910ab72a4a28745eaa2878c7db067298d743be5d7d5321018af055b5967dafe"],
  [":components=1", "d847e559c4671ca8f599edca11c5381fa286c86f21250d15b8f18b7ed76719f0"],
  [":components=2", "b47da6437cbb3c770edd4848712dc718b61ff4b818d5bd9c6867c43b22571fad"],
  [":components=4", "c77be5cf600a3d13b1c74045cfb5b39a2c6e31c43fb8ef4b6107ce99ef1556be"],
  [":components=8", "c1ea0ff2b655ab0fd0978cffe474cec477768cac0e0519ab8bce541db9d8540a"],
  [":components=5", "2afdf30619267a433920ba24f4b0f61f51b68cbb2490fc1c6579abf94d2609f3"],
  [":components=7", "48660da9cf470b96980e401c4cc3ec100e20c9d7ee97a6392e84cdc8bc5008b0"],
  [":components=15", "a910ab72a4a28745eaa2878c7db067298d743be5d7d5321018af055b5967dafe"]
] as const) {
  test(`bundled datascope renders selected RGBA readouts (${components || "default"})`, async () => {
    const result = await render(components);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.output.length, 192 * 128 * 4);
    assert.equal(createHash("sha256").update(result.output).digest("hex"), hash);
  });
}

test("bundled datascope enforces the output file budget for selected components", async () => {
  const rejected = await render(":components=1", { maxFileBytes: 192 * 128 * 4 - 1 });
  assert.notEqual(rejected.exitCode, 0);
  assert.ok(rejected.stderr.includes("limit exceeded"), rejected.stderr);
  assert.ok(rejected.output.length < 192 * 128 * 4);
  const accepted = await render(":components=1", { maxFileBytes: 192 * 128 * 4 });
  assert.equal(accepted.exitCode, 0, accepted.stderr);
  assert.equal(accepted.output.length, 192 * 128 * 4);
  assert.equal(createHash("sha256").update(accepted.output).digest("hex"),
    "d847e559c4671ca8f599edca11c5381fa286c86f21250d15b8f18b7ed76719f0");
});
