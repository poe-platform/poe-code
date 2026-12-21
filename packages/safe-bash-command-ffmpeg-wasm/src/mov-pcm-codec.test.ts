import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded from unmodified upstream FFmpeg 8.0.1: MOV falls back to the WAV tag.
test("MOV preserves G.726 through the Microsoft audio tag fallback", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.alloc(2050);
  for (let i = 0; i < 1025; i++) input.writeInt16LE((733 * i) % 16384 - 8192, i * 2);
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({ command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
        "-c:a", "g726", "-b:a", "32000", "-f", "mov", "/out.mov"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out.mov"));
    const entry = output.indexOf("stsd") + 16;
    assert.equal(output.subarray(entry, entry + 4).toString("hex"), "6d730045");
    const mdat = output.indexOf("mdat");
    const payload = output.subarray(mdat + 4, mdat - 4 + output.readUInt32BE(mdat - 4));
    assert.equal(payload.length, 513);
    assert.equal(createHash("sha256").update(payload).digest("hex"),
      "ae30f5f72707cae442c46b58e3b68455577f84d786e5329730e1d61a2e2ad37a");
    const stts = output.indexOf("stts");
    assert.equal(output.readUInt32BE(stts + 8), 1);
    assert.equal(output.readUInt32BE(stts + 12), 1);
    assert.equal(output.readUInt32BE(stts + 16), 1025);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  } finally { await fs.destroy(); }
});

// Recorded FFmpeg 5.1.4: pcm_s64be fails with "Could not find tag for codec";
// pcm_s16le succeeds with sowt and byte-for-byte input PCM, including a short block.
for (const count of [1, 1025]) {
  test(`MOV rejects signed 64-bit PCM and preserves ${count} signed 16-bit samples`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.alloc(count * 2);
    for (let i = 0; i < count; i++) input.writeInt16LE((733 * i) % 16384 - 8192, i * 2);
    const original = Buffer.from("KEEP");
    let stderr = "";
    let reserved = 0;
    const context = { command: "ffmpeg", fs, cwd: "/", env: {},
      stdin: (async function* () {})(), signal: AbortSignal.timeout(10000),
      stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; } } };
    const args = ["-v", "error", "-y", "-f", "s16le", "-ar", "48000", "-ac", "1", "-i", "/in"];
    try {
      await writeFuseFile(fs, "/in", input);
      await writeFuseFile(fs, "/out.mov", original);
      const rejected = await createFfmpegCommand().execute({ ...context,
        args: [...args, "-c:a", "pcm_s64be", "-f", "mov", "/out.mov"] });
      assert.notEqual(rejected.exitCode, 0);
      assert.ok(stderr.includes("Could not find tag for codec pcm_s64be"), stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.mov")), original);
      assert.equal(reserved, 0);
      stderr = "";
      const accepted = await createFfmpegCommand().execute({ ...context,
        args: [...args, "-c:a", "pcm_s16le", "-f", "mov", "/out.mov"] });
      assert.equal(accepted.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out.mov"));
      const entry = output.indexOf("stsd") + 16;
      assert.equal(output.toString("ascii", entry, entry + 4), "sowt");
      const mdat = output.indexOf("mdat");
      assert.ok(mdat > 0);
      assert.deepEqual(output.subarray(mdat + 4, mdat - 4 + output.readUInt32BE(mdat - 4)), input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
