import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

const ass = "[Script Info]\nScriptType: v4.00+\n[Events]\n"
  + "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
  + "Dialogue: 2,0:00:01.25,0:00:02.75,Default,Reader,0010,0020,0030,,First\\Nline\n"
  + "Dialogue: 0,0:00:03.00,0:00:04.50,Default,,0,0,0,,Last & final\n";

// FFmpeg demuxer clocks: ASS centiseconds, MicroDVD frames, MPL2/PJS deciseconds.
for (const [format, source, clock, packets] of [
  ["ass", ass, 100, [[125, 150], [300, 150]]],
  ["microdvd", "{1}{1}25\n{25}{50}First\n{75}{100}Last\n", 25, [[25, 25], [75, 25]]],
  ["mpl2", "[10][20]First\n[30][40]Last\n", 10, [[10, 10], [30, 10]]],
  ["pjs", '10,20,"First"\n30,40,"Last"\n', 10, [[10, 10], [30, 10]]]
] as const) {
  test(`bundled ffprobe retains ${format} packet units through file and chunked stdin`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const bytes = new TextEncoder().encode(source);
    await writeFuseFile(fs, "/input", bytes);
    for (const input of ["/input", "pipe:0"]) for (const forced of format === "ass" ? [false, true] : [true]) {
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", ...(forced ? ["-f", format] : []),
          "-count_packets", "-show_packets", "-show_entries",
          "stream=codec_name,codec_type,time_base,nb_read_packets:format=format_name:packet=pts,dts,duration,pts_time,dts_time,duration_time",
          "-of", "json", input],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          for (let offset = 0; offset < bytes.length; offset += 7) yield bytes.subarray(offset, offset + 7);
        } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      const label = `${input}, forced=${forced}`;
      assert.equal(result.exitCode, 0, `${label}: ${stderr}`);
      assert.equal(stderr, "", label);
      const probe = JSON.parse(stdout);
      assert.deepEqual(probe.streams, [{ codec_name: format, codec_type: "subtitle",
        time_base: `1/${clock}`, nb_read_packets: "2" }], label);
      assert.deepEqual(probe.format, { format_name: format }, label);
      assert.deepEqual(probe.packets, packets.map(([pts, duration]) => ({
        pts, dts: pts, duration, pts_time: (pts / clock).toFixed(6),
        dts_time: (pts / clock).toFixed(6), duration_time: (duration / clock).toFixed(6)
      })), label);
    }
  });
}

test("bundled ffmpeg preserves ASS elapsed times when converting centiseconds to SRT", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/input.ass", new TextEncoder().encode(ass));
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-i", "/input.ass", "/output.srt"],
    fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write() {} },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output.srt")),
    "1\n00:00:01,250 --> 00:00:02,750\nFirst\nline\n\n2\n00:00:03,000 --> 00:00:04,500\nLast & final\n\n");
});
