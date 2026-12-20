import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 7.0.2: RGB24 at 4 fps with mono PCM16LE at 8 kHz.
// MOV stsz counts PCM samples; demux packets group up to 1024 within each chunk.
const fixtures = JSON.parse(readFileSync(new URL("./fixtures/mov-pcm-packets/native.json", import.meta.url), "utf8"));

for (const fixture of fixtures) test(`bundled ffprobe retains MOV PCM packet boundaries: ${fixture.file}`, async () => {
  const bytes = readFileSync(new URL(`./fixtures/mov-pcm-packets/${fixture.file}`, import.meta.url));
  const fs = createMemoryFuseFileSystem();
  const command = createFfprobeCommand({ limits: { maxInputBytes: bytes.length, maxOutputBytes: 32768 } });
  try {
    await writeFuseFile(fs, "/in.mov", bytes);
    for (const selection of ["all", "a:0", "v:0", "first3"]) {
      const audio = selection === "first3" || selection === "a:0";
      const streams = fixture.expected.streams.filter((stream: { codec_type: string }) =>
        selection === "all" || stream.codec_type === (audio ? "audio" : "video"));
      let packets = fixture.expected.packets.filter((packet: { stream_index: number }) =>
        streams.some((stream: { index: number }) => stream.index === packet.stream_index));
      if (selection === "first3") packets = packets.slice(0, 3);
      let stdout = "", stderr = "";
      const result = await command.execute({
        command: "ffprobe", args: ["-v", "error", "-count_packets",
          ...(selection === "all" ? [] : ["-select_streams", audio ? "a:0" : "v:0"]),
          ...(selection === "first3" ? ["-read_intervals", "%+#3"] : []),
          "-show_entries", "stream=index,codec_type,time_base,start_pts,duration_ts,nb_frames,nb_read_packets:packet=stream_index,pts,dts,duration,pos,size",
          "-of", "json", "/in.mov"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, `${selection}: ${stderr}`);
      assert.equal(stderr, "");
      assert.deepEqual(JSON.parse(stdout), {
        packets, programs: [], stream_groups: [],
        streams: selection === "first3" ? streams.map((stream: object) => ({ ...stream, nb_read_packets: "3" })) : streams
      }, selection);
    }
  } finally { await fs.destroy(); }
});
