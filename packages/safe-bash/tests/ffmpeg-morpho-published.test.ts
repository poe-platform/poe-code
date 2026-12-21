import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/morpho.json" with { type: "json" };

async function run(main: Buffer, structure: Buffer, width: number, height: number, graph: string) {
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  try {
    await writeFuseFile(fs, "/in", main);
    await writeFuseFile(fs, "/in2", structure);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "info", ...["/in", "/in2"].flatMap(path => ["-f", "rawvideo", "-pixel_format", "gray",
        "-video_size", `${width}x${height}`, "-framerate", "4", "-i", path]),
      "-filter_complex", graph, "-map", "[out]", "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), main);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), structure);
    assert.equal(reserved, 0);
    return { stderr, bytes: Buffer.from(await readFuseFile(fs, "/out")) };
  } finally { await fs.destroy(); }
}

// FFmpeg 7.0.2 recordings qualify equal-rate, equal-length gray streams with
// a single active structure point. The even-sized structure has offset (+1,+1).
for (const fixture of cases) it(`bundled ffmpeg matches recorded ${fixture.name}`, async () => {
  const { width, height, frameCount } = fixture;
  const main = Buffer.alloc(width * height * frameCount);
  const structure = Buffer.alloc(main.length);
  const expected = Buffer.alloc(main.length);
  const mode = fixture.name.split("-").at(-1);
  const control = fixture.name.startsWith("null/");
  for (let t = 0; t < frameCount; t++) {
    structure[(t * height + height / 2) * width + width / 2] = 255;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const index = (t * height + y) * width + x;
      main[index] = (13 * x + 29 * y + 37 * t) % 256;
      expected[index] = control ? main[index]! : mode === "gradient" ? 0
        : x + 1 === width || y + 1 === height ? 255 : (13 * (x + 1) + 29 * (y + 1) + 37 * t) % 256;
    }
  }
  assert.equal(createHash("sha256").update(expected).digest("hex"), fixture.sha256);
  const graph = control ? "[0:v]null,showinfo[out]" : `[0:v][1:v]morpho=mode=${mode},showinfo[out]`;
  const output = await run(main, structure, width, height, graph);
  assert.deepEqual(output.bytes, expected);
  const lines = output.stderr.split("\n").filter(line => line.includes("pts_time:"));
  assert.equal(lines.length, frameCount);
  for (const [index, line] of lines.entries()) {
    assert.equal(Number(line.split("pts_time:")[1]!.trim().split(" ")[0]), index / 4);
  }
});
