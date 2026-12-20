import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "./index.js";
import cases from "./fixtures/apsyclip-input-gain.json" with { type: "json" };

// Recorded FFmpeg 5.1.4 WASM output, also checked against the 7.0.2
// no-clipping invariant: ingestion-time gain followed by a three-hop delay.
for (const { name, rate, channels, frames, filter, sha256 } of cases) {
  it(`preserves apsyclip buffered input gain: ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.alloc(frames * channels * 2);
    for (let i = 0; i < frames; i++) for (let c = 0; c < channels; c++) {
      input.writeInt16LE((i * (c + 3) * 37) % 1023 - 511, (i * channels + c) * 2);
    }
    await writeFuseFile(fs, "/in", input);
    const chunks: Uint8Array[] = [];
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      args: ["-v", "error", "-f", "s16le", "-ar", String(rate), "-ac", String(channels),
        "-i", "/in", "-af", filter, "-f", "s16le", "pipe:1"],
      command: "ffmpeg", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write(chunk) { chunks.push(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.concat(chunks);
    assert.equal(output.length, input.length);
    assert.equal(createHash("sha256").update(output).digest("hex"), sha256);
  });
}
