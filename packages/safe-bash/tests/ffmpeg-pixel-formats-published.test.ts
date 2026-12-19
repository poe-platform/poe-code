import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

for (const createCommand of [createFfmpegCommand, createFfprobeCommand]) {
  const name = createCommand().name;
  test(`bundled ${name} lists pixel formats without reading media`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const open = t.mock.method(fs, "open");
    const read = t.mock.method(fs, "read");
    let stdinReads = 0;
    async function run(args: string[], maxOutputBytes = 32768) {
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await createCommand({ limits: { maxInputBytes: 1, maxOutputBytes } }).execute({
        command: name, args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: { async *[Symbol.asyncIterator]() { stdinReads++; yield new Uint8Array([0]); throw new Error("unexpected stdin read"); } },
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
    }

    let listing: string | undefined;
    for (const flags of [[], ["-hide_banner"], ["-v", "error"]]) {
      const result = await run([...flags, "-pix_fmts"]);
      assert.equal(result.exitCode, 0, result.stderr);
      if (flags.length || name === "ffprobe") assert.equal(result.stderr, "");
      else assert.ok(result.stderr.startsWith("ffmpeg version "), result.stderr);
      listing ??= result.stdout;
      assert.equal(result.stdout, listing);
    }
    // Compact recorded FFmpeg output; the bundled engine owns the full format table.
    const lines = listing!.trimEnd().split("\n");
    assert.deepEqual(lines.slice(0, 8), [
      "Pixel formats:",
      "I.... = Supported Input  format for conversion",
      ".O... = Supported Output format for conversion",
      "..H.. = Hardware accelerated format",
      "...P. = Paletted format",
      "....B = Bitstream format",
      "FLAGS NAME            NB_COMPONENTS BITS_PER_PIXEL BIT_DEPTHS",
      "-----"
    ]);
    const rows = lines.slice(8).map(line => line.split(" ").filter(Boolean));
    for (const expected of [
      ["IO...", "rgb24", "3", "24", "8-8-8"],
      ["IO...", "yuv420p", "3", "12", "8-8-8"],
      ["I..P.", "pal8", "1", "8", "8"]
    ]) assert.deepEqual(rows.find(row => row[1] === expected[1]), expected);

    const formats = await run(["-hide_banner", "-formats"]);
    assert.equal(formats.exitCode, 0, formats.stderr);
    assert.equal(formats.stderr, "");
    assert.equal(formats.stdout.split("\n")[0], "Formats:");
    const unknown = await run(["-hide_banner", "-not-a-real-option"]);
    assert.equal(unknown.exitCode, name === "ffmpeg" ? 8 : 1);
    assert.equal(unknown.stdout, "");
    assert.ok(unknown.stderr.includes("not-a-real-option"), unknown.stderr);

    const limited = await run(["-hide_banner", "-pix_fmts"], 128);
    assert.equal(limited.exitCode, 1);
    assert.equal(limited.stderr, `${name}: Media output limit exceeded\n`);
    assert.ok(Buffer.byteLength(limited.stdout) <= 128);
    assert.equal(stdinReads, 0);
    assert.equal(open.mock.callCount(), 0);
    assert.equal(read.mock.callCount(), 0);
  });
}
