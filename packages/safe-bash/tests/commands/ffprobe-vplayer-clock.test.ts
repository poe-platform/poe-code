import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfprobeCommand } from "../../src/commands/ffprobe/index.js";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled VPlayer probing retains centiseconds through file and chunked stdin input", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const bytes = new TextEncoder().encode("0:00:01:First|line\n0:00:03:Last & final\n0:00:06:Closing\n");
  await writeFuseFile(fs, "/input", bytes);
  for (const input of ["/input", "pipe:0"]) {
    for (const format of [[], ["-f", "vplayer"]]) {
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", ...format, "-count_packets", "-show_packets", "-show_entries",
          "stream=codec_name,codec_type,time_base,nb_read_packets:format=format_name:packet=pts,dts,duration,pts_time,dts_time,duration_time",
          "-of", "json", input],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          assert.equal(input, "pipe:0", "file input must not consume stdin");
          for (let offset = 0; offset < bytes.length; offset += 7) yield bytes.subarray(offset, offset + 7);
        } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const probe = JSON.parse(stdout);
      assert.deepEqual(probe.streams, [{ codec_name: "vplayer", codec_type: "subtitle", time_base: "1/100", nb_read_packets: "3" }]);
      assert.deepEqual(probe.format, { format_name: "vplayer" });
      assert.deepEqual(probe.packets.slice(0, 2), [
        { pts: 100, dts: 100, duration: 200, pts_time: "1.000000", dts_time: "1.000000", duration_time: "2.000000" },
        { pts: 300, dts: 300, duration: 300, pts_time: "3.000000", dts_time: "3.000000", duration_time: "3.000000" }
      ]);
      assert.equal(probe.packets.length, 3);
      // The final cue's duration is independent of its source clock.
      assert.equal(probe.packets[2].pts, 600);
      assert.equal(probe.packets[2].dts, 600);
      assert.equal(probe.packets[2].pts_time, "6.000000");
    }
  }
  for (const [extension, expected] of [
    ["srt", "1\n00:00:01,000 --> 00:00:03,000\nFirst\nline\n\n2\n00:00:03,000 --> 00:00:06,000\nLast & final\n\n"],
    ["vtt", "WEBVTT\n\n00:01.000 --> 00:03.000\nFirst\nline\n\n00:03.000 --> 00:06.000\nLast & final\n"]
  ]) {
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-i", "/input", "-frames:s", "2", `/out.${extension}`],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write() {} },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/out.${extension}`)), expected);
  }
});

test("bundled subtitle probing retains neighboring MicroDVD, MPL2 and PJS clocks", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  for (const [format, text, clock, pts, duration] of [
    ["microdvd", "{1}{1}25\n{25}{75}First\n", "1/25", 25, 50],
    ["mpl2", "[10][30]First\n", "1/10", 10, 20],
    ["pjs", '10,30,"First"\n', "1/10", 10, 20]
  ] as const) {
    await writeFuseFile(fs, "/input", new TextEncoder().encode(text));
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", args: ["-v", "error", "-f", format, "-show_entries",
        "stream=time_base:packet=pts,dts,duration,pts_time,duration_time", "-of", "json", "/input"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const probe = JSON.parse(stdout);
    assert.deepEqual(probe.streams, [{ time_base: clock }], format);
    assert.deepEqual(probe.packets, [{ pts, dts: pts, duration, pts_time: "1.000000", duration_time: "2.000000" }], format);
  }
});
