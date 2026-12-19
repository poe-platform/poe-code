import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile, type FuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandDefinition } from "safe-bash-contracts";
import { createFfmpegCommand, createFfprobeCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

async function fixture(files: Record<string, Uint8Array> = {}) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  for (const [path, bytes] of Object.entries(files)) await writeFuseFile(fs, path.startsWith("/") ? path : `/work/${path}`, bytes);
  return fs;
}

async function run(command: CommandDefinition, args: string[], fs: FuseFileSystem) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await command.execute({ command: command.name, args, fs, cwd: "/work", env: {},
    stdin: toByteSource(""), signal: AbortSignal.timeout(10000),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
  });
  const stdoutBytes = Buffer.concat(stdout);
  return { ...result, stdoutBytes, stdout: stdoutBytes.toString(), stderr: Buffer.concat(stderr).toString() };
}

// One second of 48 kHz stereo PCM16, matching the FFmpeg 5.1.4 reproducer.
function wav(sample: number) {
  const bytes = Buffer.alloc(44 + 48000 * 4);
  bytes.write("RIFF"); bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8); bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(2, 22);
  bytes.writeUInt32LE(48000, 24); bytes.writeUInt32LE(48000 * 4, 28);
  bytes.writeUInt16LE(4, 32); bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36); bytes.writeUInt32LE(bytes.length - 44, 40);
  for (let offset = 44; offset < bytes.length; offset += 2) bytes.writeInt16LE(sample, offset);
  return bytes;
}

for (const [packetBytes, outputBytes] of [[undefined, 98304], [4096, 97792]] as const) {
  test(`aselect routes alternating WAV frames to an output and sink (${packetBytes ?? "default"} packet bytes)`, async t => {
    const fs = await fixture({ "/a.wav": wav(1000), "/b.wav": wav(2000) });
    t.after(() => fs.destroy());
    const result = await run(createFfmpegCommand(), ["-v", "error", "-y",
      ...(packetBytes ? ["-max_size", String(packetBytes)] : []), "-i", "/a.wav",
      "-filter_complex", "[0:a]aselect=outputs=2:expr='1+mod(n,2)'[out][skip];[skip]anullsink",
      "-map", "[out]", "-f", "s16le", "/out"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    // FFmpeg 8 defaults to 4096 samples; match 5.1.4 with 4096-byte/1024-sample packets.
    // The reference retains 23 full even frames and the final 896 samples.
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, outputBytes);
    assert.ok(output.equals(Buffer.alloc(outputBytes, Buffer.from([0xe8, 0x03]))));
  });
}

for (const format of ["s16le", "framecrc"]) {
  test(`aselect preserves sample order and timestamps on both pads (${format})`, async t => {
    const input = Buffer.alloc(40);
    for (let i = 0; i < 10; i++) {
      input.writeInt16LE(101 + i, i * 4);
      input.writeInt16LE(-101 - i, i * 4 + 2);
    }
    const fs = await fixture({ "in.raw": input });
    t.after(() => fs.destroy());
    const result = await run(createFfmpegCommand(), ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "in.raw",
      "-filter_complex", "[0:a]asetnsamples=n=3:p=0,aselect=n=2:e='1+mod(n,2)'[a][b]",
      "-map", "[a]", "-c:a", "pcm_s16le", "-f", format, "a.out",
      "-map", "[b]", "-c:a", "pcm_s16le", "-f", format, "b.out"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    const first = Buffer.from(await readFuseFile(fs, "/work/a.out"));
    const second = Buffer.from(await readFuseFile(fs, "/work/b.out"));
    if (format === "s16le") {
      assert.deepEqual(first, Buffer.concat([input.subarray(0, 12), input.subarray(24, 36)]));
      assert.deepEqual(second, Buffer.concat([input.subarray(12, 24), input.subarray(36)]));
    } else {
      // Reframed boundaries: DTS, PTS, duration and byte size.
      const rows = (bytes: Buffer) => bytes.toString().trim().split("\n")
        .filter(line => !line.startsWith("#")).map(line => line.split(",").slice(1, 5).map(Number));
      assert.deepEqual(rows(first), [[0, 0, 3, 12], [6, 6, 3, 12]]);
      assert.deepEqual(rows(second), [[3, 3, 3, 12], [9, 9, 1, 4]]);
    }
  });
}

test("aselect retains its single-output behavior", async t => {
  const input = Buffer.from("01000200030004000500060007000800", "hex");
  const fs = await fixture({ "in.raw": input });
  t.after(() => fs.destroy());
  const result = await run(createFfmpegCommand(), ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "in.raw",
    "-af", "asetnsamples=n=2:p=0,aselect='not(mod(n,2))'", "-f", "s16le", "pipe:1"],
  fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.stdoutBytes, Buffer.from("0100020005000600", "hex"));
});

for (const command of [createFfmpegCommand(), createFfprobeCommand()]) {
  test(`${command.name} lists aselect as A->N`, async t => {
    const fs = await fixture();
    t.after(() => fs.destroy());
    const result = await run(command, ["-filters"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    const line = result.stdout.split("\n").find(line => line.includes(" aselect "));
    assert.ok(line?.includes("A->N"), line);
  });
}

test("cancelling aselect output releases the admitted Wasm memory", async t => {
  const fs = await fixture();
  t.after(() => fs.destroy());
  const controller = new AbortController();
  const reason = new Error("stop selection");
  let reserved = 0;
  let checks = 0;
  const result = createFfmpegCommand().execute({ command: "ffmpeg",
    args: ["-v", "error", "-f", "lavfi", "-i", "anullsrc=r=8000:cl=stereo",
      "-filter_complex", "aselect=outputs=2:expr='1+mod(n,2)'[out][skip];[skip]anullsink",
      "-map", "[out]", "-f", "s16le", "pipe:1"],
    fs, cwd: "/work", env: {}, signal: controller.signal, stdin: toByteSource(""),
    stdout: { async write() { assert.ok(reserved > 0); controller.abort(reason); } },
    stderr: { async write() {} }, checkBudget() { checks++; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  await assert.rejects(Promise.resolve(result), error => error === reason);
  assert.equal(reserved, 0);
  assert.ok(checks > 1);
});

test("aselect rejects caller memory admission before allocating worker buffers", async t => {
  const fs = await fixture();
  t.after(() => fs.destroy());
  const reason = new Error("selection memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  const result = createFfmpegCommand().execute({ command: "ffmpeg",
    args: ["-v", "error", "-f", "lavfi", "-i", "anullsrc",
      "-filter_complex", "aselect=outputs=2:expr=2[a][b];[a]anullsink",
      "-map", "[b]", "-f", "s16le", "pipe:1"],
    fs, cwd: "/work", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
    stdout: { async write() { assert.fail("unexpected output"); } }, stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  });
  await assert.rejects(Promise.resolve(result), error => error === reason);
  assert.equal(allocations, 0);
});
