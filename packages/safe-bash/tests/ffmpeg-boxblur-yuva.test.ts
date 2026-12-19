import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./boxblur-yuva-cases.json" with { type: "json" };

const input = Buffer.from(Array.from({ length: 256 }, (_, i) => (i * i + 23 * i + 57) % 256));

async function run(filter: string) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out", Buffer.from("KEEP"));
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      fs, command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuva444p", "-video_size", "8x8",
        "-i", "/in", "-vf", filter, "-pix_fmt", "yuva444p", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    return { result, stderr, output: Buffer.from(await readFuseFile(fs, "/out")) };
  } finally {
    await fs.destroy();
  }
}

// Recorded FFmpeg 7.0.2 outputs, covering independent luma, chroma and alpha passes.
for (const { filter, hex } of cases) {
  it(`matches all four native planes for ${filter}`, async () => {
    const { result, stderr, output } = await run(filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(output.length, 256);
    assert.equal(output.toString("hex"), hex);
  });
}

it("inherits luma settings for unspecified chroma and alpha settings", async () => {
  const { result, stderr, output } = await run("boxblur=2:1");
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(output.toString("hex"), cases[3]!.hex);
});

for (const filter of ["boxblur=0:2", "boxblur=2:0", "boxblur=2:2:enable=0"]) {
  it(`preserves all four planes for ${filter}`, async () => {
    const { result, stderr, output } = await run(filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
  });
}

it("blurs alpha independently when color passes are disabled", async () => {
  const { result, stderr, output } = await run("boxblur=lr=2:lp=0:ar=1:ap=2");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output.subarray(0, 192), input.subarray(0, 192));
  assert.equal(output.subarray(192).toString("hex"), cases[2]!.hex.slice(384));
});
