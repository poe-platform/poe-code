import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 7.0.2 packet fields for 100 mono PCM16 samples at 8 kHz.
const bytes = Buffer.concat([
  Buffer.from("524946462401000057415645666d74201000000001000100401f0000803e0000020010004c49535430000000494e464f494e414d05000000536f6e670000494152540500000042616e6400005874726107000000437573746f6d000064617461c8000000", "hex"),
  Buffer.alloc(200)
]);
const fields = { pts: 0, size: "200", stream_index: 0, duration: 100, flags: "K__" };

for (const route of ["auto", "explicit", "pipe"]) {
  test(`bundled ffprobe matches packet field names without case sensitivity: ${route}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.wav", bytes);
      const selections = Object.entries(fields).map(([key, value]) => ({
        entries: `packet=${key.toUpperCase()}`, expected: { [key]: value }
      }));
      selections.push({ entries: "packet=PtS,SiZe,StReAm_InDeX,DuRaTiOn,FlAgS,pts,UNKNOWN", expected: fields });
      for (const { entries, expected } of selections) {
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand({ limits: {
          maxInputBytes: bytes.length, maxOutputBytes: 8192, memoryBytes: 40 * 1024 * 1024
        } }).execute({
          command: "ffprobe", args: ["-v", "error", "-show_entries", entries, "-of", "json",
            ...(route === "explicit" ? ["-f", "wav"] : []), route === "pipe" ? "pipe:0" : "/in.wav"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {
            assert.equal(route, "pipe", "file input must not consume stdin");
            for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
          } },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, `${entries}: ${stderr}`);
        assert.equal(stderr, "", entries);
        assert.deepEqual(JSON.parse(stdout), { packets: [expected] }, entries);
      }
    } finally { await fs.destroy(); }
  });
}

test("bundled ffprobe preserves packet count and order for mixed-case selections", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = Buffer.concat([bytes.subarray(0, 100), Buffer.alloc(20000)]);
    input.writeUInt32LE(input.length - 8, 4);
    input.writeUInt32LE(input.length - 100, 96);
    await writeFuseFile(fs, "/in.wav", input);
    let expected: unknown;
    for (const entries of ["packet=pts,size,stream_index,duration,flags", "packet=PtS,SiZe,StReAm_InDeX,DuRaTiOn,FlAgS"]) {
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand({ limits: {
        maxInputBytes: input.length, maxOutputBytes: 8192, memoryBytes: 40 * 1024 * 1024
      } }).execute({
        command: "ffprobe", args: ["-v", "error", "-show_entries", entries, "-of", "json", "/in.wav"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() { yield assert.fail("file input must not consume stdin"); } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const rows = JSON.parse(stdout).packets;
      assert.ok(rows.length > 1);
      let pts = 0;
      for (const row of rows) {
        assert.equal(row.pts, pts);
        pts += row.duration;
      }
      assert.equal(pts, 10000);
      if (expected === undefined) expected = rows;
      else assert.deepEqual(rows, expected);
    }
  } finally { await fs.destroy(); }
});

test("bundled ffprobe keeps packet section names case sensitive", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", args: ["-v", "error", "-show_entries", "PACKET=PTS", "-of", "json", "/in.wav"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield assert.fail("invalid sections must not read stdin"); } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.notEqual(result.exitCode, 0);
    assert.equal(stdout, "");
    assert.ok(stderr.includes("No match for section 'PACKET'"), stderr);
  } finally { await fs.destroy(); }
});
