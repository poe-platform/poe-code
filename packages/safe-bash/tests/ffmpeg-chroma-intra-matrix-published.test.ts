import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-chroma-intra-matrix.json" with { type: "json" };

// Recorded FFmpeg 7.0.2: MPEG-2 accepts the matrices without changing this
// stream; MJPEG changes its chroma quantization table and decoded chroma only.
for (const [codec, fixture] of Object.entries(reference)) {
  test(`bundled ${codec} accepts chroma intra matrices and the omitted control`, async t => {
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    const chroma: Buffer[] = [];
    for (const sample of fixture.cases) {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/in", input);
      let stderr = "", checks = 0, reserved = 0, peak = 0;
      const context = {
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes: number) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      };
      const command = createFfmpegCommand();
      const result = await command.execute({ ...context, args: sample.args });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      if ("sha256" in sample) {
        assert.equal(output.length, sample.bytes);
        assert.equal(createHash("sha256").update(output).digest("hex"), sample.sha256);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 1);
      assert.ok(peak > 0);
      assert.equal(reserved, 0);

      if ("matrices" in sample && "luma" in fixture) {
        // JPEG bytes vary across FFmpeg versions. Inspect the DQT
        // segments and decoded planes instead of comparing compressed bytes.
        assert.equal(output.readUInt16BE(0), 0xffd8);
        const matrices: Record<string, number[]> = {};
        for (let offset = 2; offset < output.length;) {
          const marker = output.readUInt16BE(offset);
          if (marker === 0xffda) break;
          const end = offset + 2 + output.readUInt16BE(offset + 2);
          if (marker === 0xffdb) {
            for (let start = offset + 4; start < end; start += 65) {
              const id = output[start]!;
              assert.ok(id < 16, "8-bit quantization table");
              matrices[id] = Array.from(output.subarray(start + 1, start + 65));
            }
          }
          offset = end;
        }
        assert.deepEqual(matrices, sample.matrices);
        const decoded = await command.execute({ ...context,
          args: ["-v", "error", "-i", "/out", "-pix_fmt", "yuvj420p", "-f", "rawvideo", "/decoded"] });
        assert.equal(decoded.exitCode, 0, stderr);
        const actual = Buffer.from(await readFuseFile(fs, "/decoded"));
        assert.equal(actual.length, 32 * 32 * 3 / 2);
        assert.deepEqual(actual.subarray(0, 1024), inflateSync(Buffer.from(fixture.luma, "base64")));
        // Decoded chroma differs between these FFmpeg versions. Both chroma
        // planes must change with the matrix while the native luma stays exact.
        chroma.push(actual.subarray(1024));
        assert.equal(reserved, 0);
      }
    }
    for (let index = 0; index < chroma.length; index++) {
      for (let other = index + 1; other < chroma.length; other++) {
        assert.notDeepEqual(chroma[index]!.subarray(0, 256), chroma[other]!.subarray(0, 256));
        assert.notDeepEqual(chroma[index]!.subarray(256), chroma[other]!.subarray(256));
      }
    }
  });
}

for (const stop of ["cancel", "budget"]) {
  test(`bundled chroma matrix encoding stops active processing on ${stop}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(reference.mpeg2.input, "base64")));
    const controller = new AbortController(), reason = new Error(`stop chroma matrix: ${stop}`);
    let writes = 0, reserved = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {},
      args: ["-stream_loop", "-1", ...reference.mpeg2.cases[0]!.args.slice(0, -1), "pipe:1"],
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.ok(writes > 0);
    assert.equal(reserved, 0);
  });
}

test("bundled chroma matrix encoding honors memory refusal", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(reference.mpeg2.input, "base64")));
  const reason = new Error("chroma matrix memory refused");
  let writes = 0;
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: reference.mpeg2.cases[0]!.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { writes++; } }, stderr: { async write() {} },
    memoryBudget: { reserve() { throw reason; } }
  })), error => error === reason);
  assert.equal(writes, 0);
  await assert.rejects(readFuseFile(fs, "/out"));
});
