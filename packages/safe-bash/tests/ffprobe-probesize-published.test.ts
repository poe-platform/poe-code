import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

for (const dataBytes of [1600, 160000]) {
  test(`bundled ffprobe limits stream discovery without truncating ${dataBytes}-byte WAV packet counts`, async () => {
    // PCM s16le, mono, 8 kHz. The short input has the reported 44-byte RIFF header.
    const bytes = new Uint8Array(44 + dataBytes);
    bytes.set([
      82, 73, 70, 70, 0, 0, 0, 0, 87, 65, 86, 69,
      102, 109, 116, 32, 16, 0, 0, 0, 1, 0, 1, 0,
      64, 31, 0, 0, 128, 62, 0, 0, 2, 0, 16, 0,
      100, 97, 116, 97, 0, 0, 0, 0
    ]);
    const header = new DataView(bytes.buffer);
    header.setUint32(4, bytes.length - 8, true);
    header.setUint32(40, dataBytes, true);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.wav", bytes);
      for (const input of ["/input.wav", "pipe:0"]) {
        for (const size of [undefined, 2048, 32, 31]) {
          let stdout = "", stderr = "";
          const result = await createFfprobeCommand().execute({
            command: "ffprobe", args: ["-v", dataBytes === 1600 ? "error" : "debug",
              ...(size === undefined ? [] : ["-probesize", String(size)]), "-count_packets",
              "-show_entries", "stream=codec_name,sample_rate,channels,channel_layout,width,height,pix_fmt,nb_read_packets",
              "-of", "json", input],
            fs, cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: { async *[Symbol.asyncIterator]() {
              if (input !== "pipe:0") throw new Error("File input must not consume stdin");
              for (let offset = 0; offset < bytes.length; offset += 4096) yield bytes.subarray(offset, offset + 4096);
            } },
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
          });
          const label = `${input}, probesize=${size ?? "default"}`;
          if (size === 31) {
            assert.equal(result.exitCode, 1, label);
            assert.ok(stderr.includes("out of range [32 -"), stderr);
            continue;
          }
          assert.equal(result.exitCode, 0, `${label}: ${stderr}`);
          // Upstream PCM WAV packets contain 512 samples; probing must retain all of them.
          assert.deepEqual(JSON.parse(stdout).streams, [{
            codec_name: "pcm_s16le", sample_rate: "8000", channels: 1,
            nb_read_packets: dataBytes === 1600 ? "2" : "157"
          }], label);
          if (dataBytes === 1600) assert.equal(stderr, "", label);
          else {
            const discovery = stderr.split("\n").find(line => line.includes("After avformat_find_stream_info()"));
            assert.ok(discovery, stderr);
            assert.ok(discovery.endsWith(`frames:${size === undefined ? 50 : size === 2048 ? 2 : 1}`), discovery);
            assert.equal(stderr.includes("Probe buffer size limit of"), size !== undefined, label);
            if (size !== undefined) assert.ok(stderr.includes(`Probe buffer size limit of ${size} bytes reached`), stderr);
          }
        }
      }
    } finally {
      await fs.destroy();
    }
  });
}
