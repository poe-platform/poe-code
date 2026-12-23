import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 MOVs: twelve authored 16x16 YUV420 frames at 4 fps,
// H.264 clock 16384, mono AAC clock 48000. The delayed inputs offset one track
// by 0.5s. Every video decode matches the original 4608 authored pixel bytes.
const fixtures: Record<string, string> = JSON.parse(readFileSync(new URL("./fixtures/ffmpeg-unmapped-aac.json", import.meta.url), "utf8"));
const videoHash = "411a66b4d297d3b59eac6b281ca2a0e26faf58192fc39141b06a55c67990243f";
const videoOutput = ["-fps_mode", "passthrough", "-f", "rawvideo"];

async function run(input: string, options: string[], limits = {}, signal = AbortSignal.timeout(10000)) {
  const fs = createMemoryFuseFileSystem();
  const bytes = inflateSync(Buffer.from(fixtures[input]!, "base64"));
  const chunks: Uint8Array[] = [];
  let stderr = "", reserved = 0, peak = 0, checks = 0;
  try {
    await writeFuseFile(fs, "/in.mov", bytes);
    const result = await createFfmpegCommand({ limits }).execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-copyts", "-i", "/in.mov", ...options, "pipe:1"],
      fs, cwd: "/", env: {}, signal,
      stdin: (async function* () {})(),
      stdout: { async write(chunk) { chunks.push(chunk.slice()); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(count) {
        reserved += count;
        peak = Math.max(peak, reserved);
        return () => { reserved -= count; };
      } }
    });
    assert.ok(peak > 0);
    assert.ok(checks > 0);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mov")), bytes);
    return { ...result, stderr, output: Buffer.concat(chunks) };
  } finally {
    await fs.destroy();
    assert.equal(reserved, 0);
  }
}

for (const input of ["aligned", "audio-delayed", "video-delayed"]) {
  for (const map of ["0:v:0", "0:0"]) test(`bundled MOV decodes ${input} ${map} without decoding unmapped AAC`, async () => {
    const result = await run(input, ["-map", map, ...videoOutput]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.length, 4608);
    assert.equal(createHash("sha256").update(result.output).digest("hex"), videoHash);
  });
}

for (const [input, options] of [
  ["video-only", ["-map", "0:v:0"]],
  ["aligned", ["-map", "0:v:0", "-an"]],
  ["aligned", ["-map", "0:v:0", "-c:a", "copy"]],
  ["aligned", ["-filter_complex", "[0:v:0]null[v]", "-map", "[v]"]]
] as const) test(`bundled MOV video control ${input} ${options.join(" ")}`, async () => {
  const result = await run(input, [...options, ...videoOutput]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output.length, 4608);
  assert.equal(createHash("sha256").update(result.output).digest("hex"), videoHash);
});

test("bundled MOV still decodes selected AAC and consumed audio graph inputs", async () => {
  const output = ["-t", "0.1", "-c:a", "pcm_s16le", "-f", "s16le"];
  const direct = await run("aligned", ["-map", "0:a:0", ...output]);
  const graph = await run("aligned", ["-filter_complex", "[0:a:0]anull[a]", "-map", "[a]", ...output]);
  assert.equal(direct.exitCode, 0, direct.stderr);
  assert.equal(graph.exitCode, 0, graph.stderr);
  assert.equal(direct.output.length, 9600);
  assert.ok(direct.output.some(byte => byte !== 0));
  assert.deepEqual(graph.output, direct.output);
});

test("bundled MOV decodes audio consumed by a video-only graph output", async () => {
  const result = await run("aligned", ["-filter_complex", "[0:a:0]showwaves=s=16x16:mode=point[v]",
    "-map", "[v]", "-an", "-frames:v", "1", ...videoOutput]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.output.length > 0);
});

for (const limits of [{ maxInputBytes: 1 }, { maxOutputBytes: 1 }, { maxOperations: 1 }]) {
  test(`bundled MOV video selection retains ${Object.keys(limits)[0]}`, async () => {
    const result = await run("aligned", ["-map", "0:v:0", ...videoOutput], limits);
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.output.length, 0);
  });
}

test("bundled MOV video selection respects cancellation", async () => {
  const reason = new Error("cancel MOV decode");
  await assert.rejects(run("aligned", ["-map", "0:v:0", ...videoOutput], {}, AbortSignal.abort(reason)), error => error === reason);
});
