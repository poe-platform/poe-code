import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// FFprobe 7.0.2 recordings on standalone WebVTT, including the case-sensitive error.
const input = new TextEncoder().encode("WEBVTT\n\n00:00.200 --> 00:00.900\nHello\n\n");
for (const [kind, disposition] of [
  ["subtitles", { captions: 0, descriptions: 0, metadata: 0 }],
  ["captions", { captions: 1, descriptions: 0, metadata: 0 }],
  ["descriptions", { captions: 0, descriptions: 1, metadata: 0 }],
  ["metadata", { captions: 0, descriptions: 0, metadata: 1 }],
  ["captions+descriptions", { captions: 1, descriptions: 1, metadata: 0 }],
  ["captions+metadata", { captions: 1, descriptions: 0, metadata: 1 }],
  ["descriptions+metadata", { captions: 0, descriptions: 1, metadata: 1 }],
  ["CAPTIONS", undefined]
] as const) {
  test(`bundled FFprobe preserves WebVTT -kind ${kind}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in.vtt", input);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: {
      memoryBytes: 64 * 1024 * 1024, maxInputBytes: 1024, maxOutputBytes: 4096, timeoutMs: 5000
    } }).execute({
      command: "ffprobe", args: ["-v", "error", "-kind", kind, "-show_entries",
        "stream=index,codec_name:stream_disposition=captions,descriptions,metadata", "-of", "json", "in.vtt"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, disposition ? 0 : 1, stderr);
    assert.deepEqual(JSON.parse(stdout), disposition ? {
      programs: [], stream_groups: [], streams: [{ index: 0, codec_name: "webvtt", disposition }]
    } : {});
    if (disposition) assert.equal(stderr, "");
    else assert.ok(stderr.includes("CAPTIONS"));
    assert.deepEqual(await readFuseFile(fs, "/in.vtt"), input);
  });
}
