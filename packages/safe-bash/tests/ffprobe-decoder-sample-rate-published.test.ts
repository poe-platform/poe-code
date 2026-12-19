import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// FFprobe 7.0.2: -ar sets the decoder rate while retaining the demuxer clock.
for (const [format, width] of [["s16le", 2], ["u8", 1], ["f32le", 4]] as const) {
  test(`bundled FFprobe separates ${format} decoder and demuxer sample rates`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const bytes = new Uint8Array(640 * width);
    await writeFuseFile(fs, "/in.raw", bytes);
    let output = "", diagnostic = "", reserved = 0, checks = 0;
    const context = {
      command: "ffprobe", args: [] as string[], cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield assert.fail("file input must not consume stdin"); } },
      stdout: { async write(chunk: Uint8Array) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk: Uint8Array) { diagnostic += new TextDecoder().decode(chunk); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(size: number) { reserved += size; return () => { reserved -= size; }; } }
    };
    const command = createFfprobeCommand({ limits: {
      maxInputBytes: bytes.length, maxOutputBytes: 4096, memoryBytes: 64 * 1024 * 1024, timeoutMs: 1000
    } });
    for (const option of ["-ar", "-sample_rate"]) {
      output = "";
      diagnostic = "";
      context.args = ["-v", "error", "-f", format, option, "8000", "-read_intervals", "0%+#1",
        "-show_entries", "stream=sample_rate,channels,time_base,duration_ts", "-of", "json", "/in.raw"];
      const result = await command.execute(context);
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(diagnostic, "");
      assert.deepEqual(JSON.parse(output).streams, [{ sample_rate: "8000", channels: 1,
        time_base: option === "-ar" ? "1/44100" : "1/8000", duration_ts: option === "-ar" ? 3528 : 640 }]);
      assert.equal(reserved, 0, "worker releases its memory reservation");
      assert.ok(checks > 0, "execution checks the caller CPU budget");
    }
    if (format === "s16le") {
      context.args[4] = "-ar";
      const cpuError = new Error("CPU budget rejected");
      await assert.rejects(Promise.resolve(command.execute({ ...context,
        checkBudget() { throw cpuError; }
      })), error => error === cpuError);
      const memoryError = new Error("Memory admission rejected");
      await assert.rejects(Promise.resolve(command.execute({ ...context,
        memoryBudget: { reserve() { throw memoryError; } }
      })), error => error === memoryError);
      output = "";
      diagnostic = "";
      const limited = await createFfprobeCommand({ limits: { maxInputBytes: bytes.length - 1 } }).execute(context);
      assert.equal(limited.exitCode, 1);
      assert.match(diagnostic, /input limit exceeded/);
      assert.equal(output, "");
      assert.equal(reserved, 0);
    }
  });
}
