import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded with FFprobe 7.0.2: -v error [-fpsprobesize 2] -count_packets
// -show_entries stream=<fields below> -of json <file or pipe:0>.
// The 30-frame, 4x4 FFV1 Matroska has no declared DefaultDuration. It was
// transcoded from GIF delays of 100 ms (first three), then alternating 200/330 ms.
// Probing two frames leaves avg_frame_rate unknown; the default estimates 15/4.
for (const input of ["file", "stdin"]) {
  test(`bundled ffprobe applies fpsprobesize to video and preserves audio via ${input}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const command = createFfprobeCommand({ limits: {
      maxInputBytes: 16384, maxOutputBytes: 4096, maxOperations: 10000, timeoutMs: 10000
    } });
    try {
      for (const name of ["input.wav", "variable.mkv"]) {
        const bytes = readFileSync(new URL(`./fixtures/fpsprobesize/${name}`, import.meta.url));
        await writeFuseFile(fs, `/${name}`, bytes);
        for (const size of [undefined, "-1", "2"]) {
          let stdout = "", stderr = "", memory = 0, admitted = 0;
          const result = await command.execute({ command: "ffprobe",
            args: ["-v", "error", ...(size === undefined ? [] : ["-fpsprobesize", size]),
              "-count_packets", "-show_entries", name === "input.wav"
                ? "stream=codec_name,sample_rate,channels,channel_layout,width,height,pix_fmt,nb_read_packets"
                : "stream=codec_name,r_frame_rate,avg_frame_rate,nb_read_packets",
              "-of", "json", input === "file" ? `/${name}` : "pipe:0"],
            fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
            stdin: { async *[Symbol.asyncIterator]() {
              if (input === "stdin") for (let offset = 0; offset < bytes.length; offset += 257)
                yield bytes.subarray(offset, offset + 257);
            } },
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
            inputBudget: { maxBytes: bytes.length, check(total) {
              assert.ok(total <= bytes.length); admitted = total;
            } },
            memoryBudget: { reserve(count) { memory += count; return () => { memory -= count; }; } }
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, "");
          assert.equal(admitted, bytes.length);
          assert.equal(memory, 0);
          assert.deepEqual(JSON.parse(stdout).streams, [name === "input.wav"
            ? { codec_name: "pcm_s16le", sample_rate: "8000", channels: 1, nb_read_packets: "2" }
            : { codec_name: "ffv1", r_frame_rate: "113/12", avg_frame_rate: size === "2" ? "0/0" : "15/4", nb_read_packets: "30" }]);
        }
      }
    } finally { await fs.destroy(); }
  });
}

for (const limit of ["input", "operations", "memory", "work", "cancellation"]) {
  test(`bundled ffprobe fpsprobesize respects caller ${limit}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const bytes = readFileSync(new URL("./fixtures/fpsprobesize/variable.mkv", import.meta.url));
    const controller = new AbortController();
    const reason = new Error(`caller ${limit} limit`);
    let memory = 0, stdout = "", stderr = "";
    try {
      const command = createFfprobeCommand({ limits: {
        ...(limit === "input" ? { maxInputBytes: 1 } : {}),
        ...(limit === "operations" ? { maxOperations: 1 } : {}), timeoutMs: 10000
      } });
      const run = async () => command.execute({ command: "ffprobe",
        args: ["-fpsprobesize", "2", "-show_streams", "pipe:0"],
        fs, cwd: "/", env: {}, signal: controller.signal,
        stdin: { async *[Symbol.asyncIterator]() {
          if (limit === "cancellation") controller.abort(reason);
          yield bytes;
        } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
        checkBudget() { if (limit === "work") throw reason; },
        memoryBudget: { reserve(count) {
          if (limit === "memory") throw reason;
          memory += count;
          return () => { memory -= count; };
        } }
      });
      if (limit === "cancellation") {
        await assert.rejects(run, error => error === reason);
      } else {
        assert.equal((await run()).exitCode, 1);
        assert.ok(stderr.includes(limit === "memory" || limit === "work" ? reason.message
          : `Media ${limit === "operations" ? "operation" : limit} limit exceeded`), stderr);
      }
      assert.equal(stdout, "");
      assert.equal(memory, 0);
    } finally { await fs.destroy(); }
  });
}
