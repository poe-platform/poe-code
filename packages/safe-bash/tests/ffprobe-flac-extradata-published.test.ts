import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// 37 mono s16 samples at 8 kHz. FFmpeg n7.0.2 exposes bytes [8, 42),
// excluding the fLaC signature and metadata block header.
const flac = Buffer.from(
  "664c6143800000220025002500000000000001f400f00000002598f0614cf6f300250a3163e569757a0f"
  + "fff8640800241f0280008001ffff0000000140007fff80008001ffff0000000140007fff80008001ffff"
  + "0000000140007fff80008001ffff0000000140007fff80008001ffff0000000140007fff80008001357d", "hex");
const extradata = "\n00000000: 0025 0025 0000 0000 0000 01f4 00f0 0000  .%.%............\n"
  + "00000010: 0025 98f0 614c f6f3 0025 0a31 63e5 6975  .%..aL...%.1c.iu\n"
  + "00000020: 7a0f                                     z.\n";

test("bundled ffprobe exposes FLAC STREAMINFO size and only requested data", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createFfprobeCommand({ limits: {
    maxInputBytes: 16384, maxOutputBytes: 4096, maxFileBytes: 16384, maxOperations: 10000, timeoutMs: 10000
  } });
  // A Vorbis title comment followed by padding must not enter codec extradata.
  const header = Buffer.from(flac.subarray(0, 42));
  header[4] = 0;
  const tagged = Buffer.concat([header, Buffer.from([
    4, 0, 0, 19, 0, 0, 0, 0, 1, 0, 0, 0, 7, 0, 0, 0,
    ...new TextEncoder().encode("TITLE=x"), 129, 0, 0, 4, 0, 0, 0, 0
  ]), flac.subarray(42)]);
  try {
    const multiFrame = readFileSync(new URL("../../safe-bash-command-ffprobe/src/fixtures/unknown-duration.flac", import.meta.url));
    const multiFrameData = "\n00000000: 0400 0400 0000 0000 0815 01f4 00f0 0000  ................\n"
      + "00000010: 0000 0000 0000 0000 0000 0000 0000 0000  ................\n"
      + "00000020: 0000                                     ..\n";
    for (const [bytes, expectedData] of [[flac, extradata], [tagged, extradata], [multiFrame, multiFrameData]] as const) {
      await writeFuseFile(fs, "/in.flac", bytes);
      for (const input of ["/in.flac", "pipe:0"]) {
        for (const fields of ["codec_name,extradata_size,extradata", "codec_name,extradata_size"]) {
          for (const showData of [false, true]) {
            let stdout = "", stderr = "";
            const result = await command.execute({ command: "ffprobe",
              args: ["-v", "error", "-show_streams", ...(showData ? ["-show_data"] : []),
                "-show_entries", `stream=${fields}:stream_disposition=:stream_tags=`, "-of", "json", input],
              fs, cwd: "/", env: {}, signal: new AbortController().signal,
              stdin: { async *[Symbol.asyncIterator]() {
                for (let offset = 0; offset < bytes.length; offset += 7) yield bytes.subarray(offset, offset + 7);
              } },
              stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
              stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
            });
            assert.equal(result.exitCode, 0, stderr);
            assert.equal(stderr, "");
            assert.deepEqual(JSON.parse(stdout).streams, [{ codec_name: "flac", extradata_size: 34,
              ...(showData && fields.endsWith(",extradata") ? { extradata: expectedData } : {}) }]);
          }
        }
      }
    }
  } finally {
    await fs.destroy();
  }
});
