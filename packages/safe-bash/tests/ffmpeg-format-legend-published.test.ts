import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// FFmpeg n7.0.2 fftools/opt_common.c, show_formats_devices:
// the third capability column is reserved for devices; names have minimum width 15.
const header = "Formats:\n D.. = Demuxing supported\n .E. = Muxing supported\n ..d = Is a device\n ---\n";

for (const createCommand of [createFfmpegCommand, createFfprobeCommand]) {
  const name = createCommand().name;
  test(`bundled ${name} uses the three-column format legend without reading media`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const open = t.mock.method(fs, "open");
    const read = t.mock.method(fs, "read");

    for (const [flag, wav] of [
      ["-formats", " DE  wav             WAV / WAVE (Waveform Audio)"],
      ["-muxers", "  E  wav             WAV / WAVE (Waveform Audio)"],
      ["-demuxers", " D   wav             WAV / WAVE (Waveform Audio)"]
    ] as const) {
      let stdout = "", stderr = "";
      const result = await createCommand().execute({
        command: name, args: ["-hide_banner", flag], fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000),
        stdin: { async *[Symbol.asyncIterator]() { yield assert.fail("unexpected stdin read"); } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.ok(stdout.startsWith(header), stdout.slice(0, header.length));
      assert.ok(stdout.endsWith("\n"));
      const rows = stdout.slice(header.length).trimEnd().split("\n");
      assert.ok(rows.includes(wav), `${flag}: missing exact WAV row`);
      if (flag !== "-muxers") {
        assert.ok(rows.includes(" D   mov,mp4,m4a,3gp,3g2,mj2 QuickTime / MOV"), `${flag}: long names must not be truncated`);
      }
      for (const row of rows) {
        assert.equal(row[0], " ", row);
        assert.ok(row[3] === " " || row[3] === "d", row);
        assert.equal(row[4], " ", row);
        if (flag === "-muxers") assert.equal(row.slice(1, 3), " E", row);
        if (flag === "-demuxers") assert.equal(row.slice(1, 3), "D ", row);
      }
    }
    assert.equal(open.mock.callCount(), 0);
    assert.equal(read.mock.callCount(), 0);
  });
}
