import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 7.0.2 parent and child field results for this 300-byte PCM16 WAV.
const bytes = Buffer.concat([
  Buffer.from("524946462401000057415645666d74201000000001000100401f0000803e0000020010004c49535430000000494e464f494e414d05000000536f6e670000494152540500000042616e6400005874726107000000437573746f6d000064617461c8000000", "hex"),
  Buffer.alloc(200)
]);

test("bundled ffprobe selects WAV disposition sections independently of parent fields", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.wav", bytes);
    for (const [entries, expected] of [
      ["stream=disposition", { programs: [], stream_groups: [], streams: [{}] }],
      ["stream=disposition,codec_name", { programs: [], stream_groups: [], streams: [{ codec_name: "pcm_s16le" }] }],
      ["stream=DiSpOsItIoN,CODEC_NAME", { programs: [], stream_groups: [], streams: [{ codec_name: "pcm_s16le" }] }],
      ["stream_disposition=default", { streams: [{ disposition: { default: 0 } }] }],
      ["stream_disposition=DEFAULT", { streams: [{ disposition: { default: 0 } }] }],
      ["stream_disposition=FORCED", { streams: [{ disposition: { forced: 0 } }] }],
      ["stream_disposition=default,FORCED", { streams: [{ disposition: { default: 0, forced: 0 } }] }],
      ["stream_disposition=DeFaUlT,fOrCeD,DEFAULT,unknown", { streams: [{ disposition: { default: 0, forced: 0 } }] }],
      ["stream=disposition,codec_name:stream_disposition=DEFAULT", {
        programs: [], stream_groups: [], streams: [{ codec_name: "pcm_s16le", disposition: { default: 0 } }]
      }],
      ["Stream=disposition", undefined],
      ["STREAM_DISPOSITION=default", undefined]
    ] as const) {
      for (const input of ["/in.wav", "pipe:0"]) for (const explicit of [false, true]) {
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand({ limits: {
          maxInputBytes: bytes.length, maxOutputBytes: 8192, memoryBytes: 40 * 1024 * 1024
        } }).execute({
          command: "ffprobe", args: ["-v", "error", "-show_entries", entries, "-of", "json",
            ...(explicit ? ["-f", "wav"] : []), input],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {
            assert.equal(input, "pipe:0", "file input must not consume stdin");
            for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
          } },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        const route = `${entries}, ${input}, explicit=${explicit}`;
        if (expected === undefined) {
          assert.equal(result.exitCode, 1, route);
          assert.ok(stderr.includes(`No match for section '${entries.split("=")[0]}'`), `${route}: ${stderr}`);
        } else {
          assert.equal(result.exitCode, 0, `${route}: ${stderr}`);
          assert.equal(stderr, "", route);
          assert.deepEqual(JSON.parse(stdout), expected, route);
        }
      }
    }
  } finally { await fs.destroy(); }
});
