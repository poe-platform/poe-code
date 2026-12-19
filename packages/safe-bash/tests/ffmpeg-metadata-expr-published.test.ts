import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const input = Buffer.from(Array.from({ length: 320 }, (_, i) => i % 256));

async function run(selection: string, prefix = "") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs,
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray",
        "-video_size", "8x8", "-framerate", "5", "-i", "/in", "-vf",
        `${prefix}metadata=mode=add:key=score:value=123,metadata=mode=select:key=score:${selection},metadata=mode=print:file=/tags`,
        "-vsync", "0", "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { ...result, stderr,
      output: result.exitCode === 0 ? Buffer.from(await readFuseFile(fs, "/out")) : undefined,
      tags: result.exitCode === 0 ? new TextDecoder().decode(await readFuseFile(fs, "/tags")) : undefined };
  } finally { await fs.destroy(); }
}

// Recorded FFmpeg 5.1.4 WASM results: VALUE1-VALUE2 rejects 123 and keeps 122.
for (const value of [123, 122]) {
  it(`evaluates video metadata VALUE1-VALUE2 with requested value ${value}`, async () => {
    const result = await run(`value=${value}:function=expr:expr=VALUE1-VALUE2`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, value === 122 ? input : Buffer.alloc(0));
    assert.equal(result.tags, value === 122
      ? "frame:0    pts:0       pts_time:0\nscore=123\n"
        + "frame:1    pts:1       pts_time:0.2\nscore=123\n"
        + "frame:2    pts:2       pts_time:0.4\nscore=123\n"
        + "frame:3    pts:3       pts_time:0.6\nscore=123\n"
        + "frame:4    pts:4       pts_time:0.8\nscore=123\n" : "");
  });
}

it("evaluates each frame's metadata and preserves selected frame order and timestamps", async () => {
  const result = await run("value=122:function=expr:expr=VALUE1-VALUE2",
    "metadata=add:key=score:value=122:enable='eq(n,1)+eq(n,3)',");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, Buffer.concat([input.subarray(0, 64), input.subarray(128, 192), input.subarray(256)]));
  assert.equal(result.tags, "frame:0    pts:0       pts_time:0\nscore=123\n"
    + "frame:1    pts:2       pts_time:0.4\nscore=123\n"
    + "frame:2    pts:4       pts_time:0.8\nscore=123\n");
});

for (const expression of [undefined, "UNKNOWN", "VALUE1-"]) {
  it(`rejects ${expression ?? "missing"} video metadata expressions`, async () => {
    const result = await run("value=122:function=expr" + (expression === undefined ? "" : `:expr=${expression}`));
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("Invalid argument"), result.stderr);
  });
}
