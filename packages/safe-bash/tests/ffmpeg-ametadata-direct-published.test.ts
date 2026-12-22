import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2: 192 mono PCM16 samples at 8 kHz, split into 32-sample frames.
// Direct mode writes each header and value separately; buffered mode writes 247 bytes.
const records = [
  "frame:0    pts:0       pts_time:0\na=2\n",
  "frame:1    pts:32      pts_time:0.004\na=2\n",
  "frame:2    pts:64      pts_time:0.008\na=2\n",
  "frame:3    pts:96      pts_time:0.012\na=2\n",
  "frame:4    pts:128     pts_time:0.016\na=2\n",
  "frame:5    pts:160     pts_time:0.02\na=2\n"
];
const input = Uint8Array.from({ length: 384 }, (_, i) => i % 256);

for (const framed of [false, true]) for (const direct of [0, 1]) {
  test(`bundled audio metadata direct=${direct || "default"}, reframed=${framed} preserves recorded writes, visible prefixes and PCM`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/tags", new TextEncoder().encode("KEEP"));
    const { ino: tags } = await fs.lookup(fs.root, new TextEncoder().encode("tags"));
    t.after(async () => { await fs.forget(tags, 1); await fs.destroy(); });
    const report = framed ? records.join("") : records[0]!;
    const lengths: number[] = [], visible: string[] = [];
    const write = fs.write!;
    fs.write = async (ino, fh, offset, bytes, options) => {
      const count = await write(ino, fh, offset, bytes, options);
      if (ino === tags) {
        lengths.push(bytes.length);
        visible.push(new TextDecoder().decode(await readFuseFile(fs, "/tags")));
        // A pending filesystem write must delay the next header/value and PCM.
        await setImmediate();
        assert.equal(lengths.reduce((sum, length) => sum + length, 0), Number(offset) + count);
      } else assert.equal(visible.at(-1), report, "PCM follows the completed report");
      return count;
    };
    let stderr = "";
    const result = await createFfmpegCommand({ limits: { maxFileBytes: (framed ? 247 : 38) + input.length } }).execute({
      command: "ffmpeg", fs,
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
        "-af", `${framed ? "asetnsamples=n=32:p=0," : ""}ametadata=mode=add:key=a:value=2,ametadata=mode=print:file=/tags${direct ? ":direct=1" : ""}`,
        "-f", "s16le", "/out"],
      cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(lengths, direct ? framed ? [34, 4, 38, 4, 38, 4, 38, 4, 38, 4, 37, 4] : [34, 4] : [report.length]);
    let end = 0;
    assert.deepEqual(visible, lengths.map(length => report.slice(0, end += length)));
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/tags")), report);
    assert.deepEqual(await readFuseFile(fs, "/out"), input);
  });
}

for (const stop of ["cancel", "report limit", "PCM limit", "memory"] as const) {
  test(`bundled direct audio metadata respects ${stop} and releases reservations`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    const controller = new AbortController();
    const reason = new Error(`stop audio metadata: ${stop}`);
    let writes = 0, reserved = 0, peak = 0, stderr = "";
    const write = fs.write!;
    fs.write = async (...args) => {
      const count = await write(...args);
      writes++;
      if (stop === "cancel" && writes === 2) controller.abort(reason);
      return count;
    };
    const result = Promise.resolve(createFfmpegCommand({ limits: {
      maxFileBytes: stop === "report limit" ? 38 : stop === "PCM limit" ? 630 : 631
    } }).execute({
      command: "ffmpeg", fs,
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
        "-af", "asetnsamples=n=32:p=0,ametadata=mode=add:key=a:value=2,ametadata=mode=print:file=/tags:direct=1",
        "-f", "s16le", "/out"],
      cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) {
        if (stop === "memory") throw reason;
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    }));
    if (stop === "cancel" || stop === "memory") await assert.rejects(result, error => error === reason);
    else {
      assert.equal((await result).exitCode, 1);
      assert.ok(stderr.includes("Media file write limit exceeded"), stderr);
    }
    assert.equal(writes, stop === "memory" ? 0 : stop === "PCM limit" ? 12 : 2);
    if (stop !== "memory") {
      assert.ok(peak > 0);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/tags")), stop === "PCM limit" ? records.join("") : records[0]);
    }
    assert.equal(reserved, 0);
  });
}
