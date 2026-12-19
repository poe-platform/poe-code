import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Full RGBA output hashes recorded independently with @ffmpeg/core 0.12.10.
// The 8x6 source has distinct neighboring samples, including alpha.
for (const [options, hash] of [
  ["", "a910ab72a4a28745eaa2878c7db067298d743be5d7d5321018af055b5967dafe"],
  [":x=0:y=0", "a910ab72a4a28745eaa2878c7db067298d743be5d7d5321018af055b5967dafe"],
  [":x=1", "a35f8fdfb36c4e3bb32b3600ae925baa99fb85109599bba2eec15f68cb96ad76"],
  [":y=1", "9065f4918bdb3e77390b3acf60a26e1dedeb839c2c682cf26c1c89732cd742ac"],
  [":x=1:y=1", "0f5be64dc224e1c9509e631587b088604b74a2b54f7811ba7ff98cf5f7622b5a"],
  [":x=2", "dc5c6291c9411b804f70a210745980d25c2b8b32fbb35b36bbeb9297fe25b580"],
  [":y=2", "10daa38667dfc9ce03631dbd4b2439bedfc2d5c0febcc0d57551143c5d3879eb"],
  [":x=7:y=5", "8f27454d54a1dad7dfec268be442cf841ac00dbd60bc3bbe98ba73d81df3b1d6"],
  [":x=8", "e24912aef53085676296bb5febce1d2852e9ed7e5d6c08a3d88967e377e7ea31"],
  [":y=6", "e24912aef53085676296bb5febce1d2852e9ed7e5d6c08a3d88967e377e7ea31"]
] as const) {
  it(`bundled datascope${options} preserves recorded RGBA readouts and dimensions`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Uint8Array.from({ length: 8 * 6 * 4 }, (_, i) => (29 * i + 17 * Math.floor(i / 5)) % 256);
    let stderr = "", reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgba",
          "-video_size", "8x6", "-framerate", "4", "-i", "/in",
          "-vf", `datascope=size=192x128${options}`, "-frames:v", "1",
          "-pix_fmt", "rgba", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, 192 * 128 * 4);
      assert.equal(createHash("sha256").update(output).digest("hex"), hash);
      assert.deepEqual(await readFuseFile(fs, "/in"), input);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}

it("bundled datascope offsets respect the output byte limit and release memory", async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = "", reserved = 0, written = 0;
  try {
    await writeFuseFile(fs, "/in", new Uint8Array(8 * 6 * 4));
    const result = await createFfmpegCommand({ limits: { maxOutputBytes: 1024 } }).execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba",
        "-video_size", "8x6", "-framerate", "4", "-i", "/in",
        "-vf", "datascope=size=192x128:x=1:y=1", "-frames:v", "1",
        "-pix_fmt", "rgba", "-f", "rawvideo", "pipe:1"],
      stdin: (async function* () {})(), stdout: { async write(bytes) { written += bytes.length; } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes("output limit exceeded"), stderr);
    assert.ok(written <= 1024);
    assert.equal(reserved, 0);
  } finally { await fs.destroy(); }
});
