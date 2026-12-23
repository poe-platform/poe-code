import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// FFprobe 7.0.2 recordings of faststart MP4/MOV and fragmented H.264 MP4.
// Pipe transport preserves container timing, streams and packet hashes.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffprobe-mov-pipe.json.gz", import.meta.url
))).toString()) as {
  name: string;
  base64: string;
  expected: { format: Record<string, string>; streams: object[]; packets: object[] };
}[];

for (const fixture of fixtures) {
  test(`bundled ffprobe keeps MOV input size tied to its transport: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const bytes = Buffer.from(fixture.base64, "base64");
    await writeFuseFile(fs, "/input.mov", bytes);
    for (const [input, chunkSize] of [
      ["/input.mov", bytes.length], ["pipe:0", bytes.length], ["pipe:0", 113], ["-", 113]
    ] as const) {
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", "-show_data_hash", "sha256", "-show_entries",
          "format=format_name,start_time,duration,size:stream=index,codec_name,time_base,start_pts,start_time,duration_ts,duration:packet=stream_index,pts,dts,duration,pts_time,dts_time,flags,data_hash",
          "-of", "json", input],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: { async *[Symbol.asyncIterator]() {
          assert.notEqual(input, "/input.mov", "file probing must not consume stdin");
          for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize);
        } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      const label = `${input}, chunks of ${chunkSize}`;
      assert.equal(result.exitCode, 0, `${label}: ${stderr}`);
      assert.equal(stderr, "", label);
      const { format, streams, packets } = JSON.parse(stdout);
      const expectedFormat = { ...fixture.expected.format };
      if (input === "pipe:0") delete expectedFormat.size;
      // This runtime's '-' descriptor reports zero; pipe:0 has unknown size.
      if (input === "-") expectedFormat.size = "0";
      assert.deepEqual(format, expectedFormat, label);
      assert.deepEqual(streams, fixture.expected.streams, label);
      assert.deepEqual(packets, fixture.expected.packets, label);
    }
  });
}
