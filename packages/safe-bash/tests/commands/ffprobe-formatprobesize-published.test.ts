import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfprobeCommand } from "../../src/commands/ffprobe/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

// 800 mono PCM16 samples at 8 kHz, with the compact RIFF header.
const wav = Buffer.concat([
  Buffer.from("524946466406000057415645666d74201000000001000100401f0000803e0000020010006461746140060000", "hex"),
  Buffer.alloc(1600)
]);

test("bundled ffprobe honors formatprobesize for file and stdin WAV detection", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/input.wav", wav);
  const report = ["-count_packets", "-show_entries", "stream=codec_name,sample_rate,channels,channel_layout,width,height,pix_fmt,nb_read_packets", "-of", "json"];
  async function run(input: string, options: string[]) {
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({ command: "ffprobe",
      args: ["-v", "error", ...options, ...report, input],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {
        assert.equal(input, "pipe:0");
        for (let offset = 0; offset < wav.length; offset += 71) yield wav.subarray(offset, offset + 71);
      } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { ...result, stdout, stderr };
  }
  for (const input of ["/input.wav", "pipe:0"]) {
    for (const options of [[], ["-formatprobesize", "2048"], ["-formatprobesize", "0"], ["-formatprobesize", "1", "-f", "wav"]]) {
      const result = await run(input, options);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout).streams, [{
        codec_name: "pcm_s16le", sample_rate: "8000", channels: 1, nb_read_packets: "2"
      }]);
    }
    const rejected = await run(input, ["-formatprobesize", "1"]);
    assert.equal(rejected.exitCode, 1);
    assert.ok(rejected.stderr.includes("cannot be < 2048"), rejected.stderr);
  }
});

test("bundled ffprobe detects WAV without preloading the PCM payload", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const size = 512 * 1024 * 1024 + 44;
  const header = Buffer.from(wav.subarray(0, 44));
  header.writeUInt32LE(size - 8, 4);
  header.writeUInt32LE(size - 44, 40);
  await writeFuseFile(fs, "/input.wav", header);
  let readBytes = 0, closes = 0, stdout = "", stderr = "";
  const source = new Proxy(fs, { get(target, key) {
    if (key === "getattr") return async (...args: Parameters<typeof fs.getattr>) => {
      const attr = await target.getattr(...args);
      return attr.type === "file" ? { ...attr, size: BigInt(size) } : attr;
    };
    if (key === "read") return async (...args: Parameters<typeof fs.read>) => {
      const offset = Number(args[2]), length = Math.min(args[3], size - offset);
      readBytes += length;
      assert.ok(readBytes <= 128 * 1024, "format detection must not preload the PCM payload");
      const bytes = new Uint8Array(length);
      if (offset < header.length) bytes.set(header.subarray(offset, offset + length));
      return bytes;
    };
    if (key === "release") return async (...args: Parameters<typeof fs.release>) => {
      closes++;
      return target.release(...args);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const result = await createFfprobeCommand({ limits: { maxInputBytes: size } }).execute({ command: "ffprobe",
    args: ["-v", "error", "-formatprobesize", "2048", "-nofind_stream_info", "-show_entries", "stream=codec_name", "-of", "json", "/input.wav"],
    fs: source, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(JSON.parse(stdout).streams, [{ codec_name: "pcm_s16le" }]);
  assert.ok(readBytes > 0);
  assert.equal(closes, 1);
});

test("formatprobesize bounds detection separately from explicit demuxing", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  // A 4 KiB ID3 padding tag puts the FLAC signature beyond the smaller limit.
  const tag = Buffer.alloc(4096);
  tag.set([73, 68, 51, 4, 0, 0, 0, 0, 31, 118]);
  const flac = Buffer.from(
    "664c6143800000220025002500000000000001f400f00000002598f0614cf6f300250a3163e569757a0f"
    + "fff8640800241f0280008001ffff0000000140007fff80008001ffff0000000140007fff80008001ffff"
    + "0000000140007fff80008001ffff0000000140007fff80008001ffff0000000140007fff80008001357d", "hex");
  await writeFuseFile(fs, "/input", Buffer.concat([tag, flac]));
  for (const options of [[], ["-formatprobesize", "2048"], ["-formatprobesize", "8192"], ["-formatprobesize", "2048", "-f", "flac"]]) {
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({ command: "ffprobe",
      args: [...options, "-show_entries", "stream=codec_name", "-of", "json", "/input"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    if (options.length === 2 && options[1] === "2048") {
      assert.equal(result.exitCode, 1);
      assert.ok(stderr.includes("Invalid data found when processing input"), stderr);
    } else {
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(JSON.parse(stdout).streams, [{ codec_name: "flac" }]);
    }
  }
});

for (const mode of ["input", "operations", "work", "memory", "cancel"]) test(`formatprobesize preserves the caller ${mode} limit`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const controller = new AbortController();
  const reason = new Error(`caller ${mode} limit`);
  let reserved = 0, started = false, stdout = "", stderr = "";
  const command = createFfprobeCommand({ limits: mode === "operations" ? { maxOperations: 1 } : {} });
  const pending = Promise.resolve(command.execute({ command: "ffprobe",
    args: ["-formatprobesize", "2048", "pipe:0"],
    fs, cwd: "/", env: {}, signal: controller.signal,
    inputBudget: { maxBytes: wav.length, check() { if (mode === "input") throw reason; } },
    checkBudget() { if (mode === "work" && started) throw reason; },
    memoryBudget: { reserve(bytes) {
      if (mode === "memory") throw reason;
      reserved += bytes;
      return () => { reserved -= bytes; };
    } },
    stdin: { async *[Symbol.asyncIterator]() {
      started = true;
      if (mode === "cancel") controller.abort(reason);
      yield wav;
    } },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }));
  if (mode === "work" || mode === "cancel") await assert.rejects(pending, error => error === reason);
  else {
    assert.equal((await pending).exitCode, 1, mode);
    const diagnostic = mode === "input" ? "I/O error" : mode === "operations" ? "operation limit exceeded" : reason.message;
    assert.ok(stderr.includes(diagnostic), stderr);
  }
  assert.equal(stdout, "", mode);
  assert.equal(reserved, 0, mode);
});
