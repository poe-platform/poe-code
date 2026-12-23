import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, createFfprobeCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/ffmpeg-forced-subtitle.json" with { type: "json" };

// Native FFmpeg/FFprobe 7.0.2 recorded these dispositions and subtitle packet hashes.
// The MKV has H.264, AAC, English default and French forced subtitles.
const input = readFileSync(new URL("./fixtures/ffmpeg-forced-subtitle.mkv", import.meta.url));

function boxes(bytes: Buffer, type: string): Buffer[] {
  const matches: Buffer[] = [];
  for (let offset = 0; offset < bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    assert.ok(size >= 8 && offset + size <= bytes.length);
    if (bytes.toString("ascii", offset + 4, offset + 8) === type)
      matches.push(bytes.subarray(offset + 8, offset + size));
    offset += size;
  }
  return matches;
}

for (const stop of ["memory", "cpu", "cancel", "output"]) {
  test(`bundled forced subtitle remux respects ${stop} limits`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in.mkv", input);
    const controller = new AbortController(), reason = new Error(`subtitle ${stop} limit`);
    let reserved = 0, written = 0, stderr = "";
    const inherited = cases.find(item => item.name === "p-all")!;
    const execution = createFfmpegCommand({ limits: stop === "output" ? { maxOutputBytes: 32 } : {} }).execute({
      command: "ffmpeg", args: [...inherited.args.slice(0, -1),
        "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        written += bytes.length;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { if (stop === "cpu" && written > 0) throw reason; },
      memoryBudget: { reserve(bytes) {
        if (stop === "memory") throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    });
    if (stop === "output") {
      assert.notEqual((await execution).exitCode, 0);
      assert.ok(stderr.includes("limit exceeded"), stderr);
      assert.ok(written <= 32);
    } else {
      await assert.rejects(Promise.resolve(execution), error => error === reason);
      if (stop === "memory") assert.equal(written, 0);
      else assert.ok(written > 0);
    }
    assert.equal(reserved, 0);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mkv")), input);
  });
}

for (const { name, ext, args, dispositions, subtitlePackets, commentary } of cases) {
  test(`bundled FFmpeg preserves forced subtitle roles: ${name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in.mkv", input);
    let stdout = "", stderr = "";
    let reserved = 0, peak = 0;
    const context = {
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes: number) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    };
    const result = await createFfmpegCommand().execute({ ...context, command: "ffmpeg", args });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, "");
    assert.equal(stderr, "");
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mkv")), input);

    const output = Buffer.from(await readFuseFile(fs, `/out.${ext}`));
    if (ext === "mp4") {
      const tracks = boxes(boxes(output, "moov")[0]!, "trak");
      assert.deepEqual(tracks.map((track, index) => {
        const roles = boxes(track, "udta").flatMap(udta => boxes(udta, "kind"));
        assert.deepEqual(roles.map(role => role.toString()).sort(), [
          ...(dispositions[index]![1] ? ["\0\0\0\0urn:mpeg:dash:role:2011\0forced-subtitle\0"] : []),
          ...(commentary.includes(index) ? ["\0\0\0\0urn:mpeg:dash:role:2011\0commentary\0"] : [])
        ].sort());
        const header = boxes(track, "tkhd")[0]!;
        return header.readUInt32BE(0) & 1;
      }), dispositions.map(disposition => disposition[0]));
    }

    const probe = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
      args: ["-show_entries", "stream_disposition=default,forced", "-of", "json", `/out.${ext}`] });
    assert.equal(probe.exitCode, 0, stderr);
    assert.deepEqual(JSON.parse(stdout).streams.map((stream: { disposition: { default: number; forced: number } }) =>
      [stream.disposition.default, stream.disposition.forced]), dispositions);
    stdout = "";
    const packets = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
      args: ["-select_streams", "s", "-show_packets", "-show_data_hash", "sha256",
        "-show_entries", "packet=stream_index,data_hash", "-of", "json", `/out.${ext}`] });
    assert.equal(packets.exitCode, 0, stderr);
    assert.deepEqual(JSON.parse(stdout).packets, subtitlePackets);
    assert.equal(stderr, "");
    assert.equal(reserved, 0);
  });
}
