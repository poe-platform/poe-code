import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

function frame(alpha: number) {
  return Buffer.concat([100, 90, 140, alpha].map(value => Buffer.alloc(32 * 32, value)));
}

async function merge(option: string, matteCount: number) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", Buffer.concat(Array.from({ length: 4 }, (_, i) => frame(40 + 40 * i))));
    await writeFuseFile(fs, "/mask", Buffer.concat(Array.from({ length: matteCount }, (_, i) => Buffer.alloc(32 * 32, 60 + 30 * i))));
    await writeFuseFile(fs, "/out", Buffer.from("untouched"));
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuva444p", "-s", "32x32", "-r", "4", "-i", "/in",
        "-f", "rawvideo", "-pix_fmt", "gray", "-s", "32x32", "-r", "4", "-i", "/mask",
        "-filter_complex", `[0:v][1:v]alphamerge${option ? `=${option}` : ""}[v]`,
        "-map", "[v]", "-pix_fmt", "yuva444p", "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { ...result, stderr, bytes: Buffer.from(await readFuseFile(fs, "/out")) };
  } finally {
    await fs.destroy();
  }
}

// At secondary EOF, framesync stops, preserves the primary alpha, or holds
// the final matte. Repeat mode also holds the primary when it ends first.
for (const [option, policy] of [
  ["", "repeat"], ["eof_action=repeat", "repeat"],
  ["eof_action=endall", "stop"], ["shortest=1", "stop"],
  ["eof_action=pass", "pass"], ["repeatlast=0", "pass"]
] as const) {
  it(`bundled alphamerge synchronizes ${option || "defaults"} across equal and unequal input lengths`, async () => {
    for (const matteCount of [1, 2, 4, 6]) {
      const result = await merge(option, matteCount);
      assert.equal(result.exitCode, 0, result.stderr);
      const count = policy === "stop" ? Math.min(4, matteCount) : policy === "repeat" ? Math.max(4, matteCount) : 4;
      const expected = Buffer.concat(Array.from({ length: count }, (_, i) => frame(
        i >= matteCount && policy === "pass" ? 40 + 40 * i : 60 + 30 * Math.min(i, matteCount - 1)
      )));
      assert.equal(result.bytes.length, expected.length, `${matteCount} matte frames: output length`);
      assert.ok(result.bytes.equals(expected), `${matteCount} matte frames: exact YUV and alpha planes`);
    }
  });
}

for (const option of ["eof_action=invalid", "shortest=invalid", "repeatlast=invalid"]) {
  it(`bundled alphamerge rejects ${option} without replacing output`, async () => {
    const result = await merge(option, 1);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("alphamerge"), result.stderr);
    assert.equal(result.bytes.toString(), "untouched");
  });
}
