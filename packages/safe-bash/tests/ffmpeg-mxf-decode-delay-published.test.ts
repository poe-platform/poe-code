import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import fixture from "./fixtures/ffmpeg-matroska-copy.json" with { type: "json" };

// Two 57-byte MPEG-2 I pictures at 25 fps. FFmpeg n7 delays DTS by one
// frame when the sequence extension's low_delay bit is clear, even for I pictures.
for (const { lowDelay, dts, hashes } of [
  { lowDelay: false, dts: [-1, 0], hashes: [
    "2671ad4fd6dc2b7b040451f39bc3211b1575d3b4269c2fe962b6869761e36545",
    "24e69ad8a05ff4f8871f29f82ee2b98e584b8474913f1ba97ffefc9510b9af59"
  ] },
  { lowDelay: true, dts: [0, 1], hashes: [
    "435f00e36fda25efdb09a86a9a5e39f75460b8531ea8964d37629b64a91ef7ae",
    "03a55295f9202de1fa967d3666489f756e6529167a64690454b1fc05cdb8e4d0"
  ] }
]) {
  test(`bundled FFmpeg and FFprobe preserve MXF decode delay (low_delay=${Number(lowDelay)})`, async t => {
    const input = Buffer.from(fixture.mpeg2MxfHex, "hex");
    if (lowDelay) {
      // Only change low_delay in the two sequence extensions.
      input[6185] = input[6185]! | 0x80;
      input[7209] = input[7209]! | 0x80;
    }
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    for (const command of [createFfmpegCommand(), createFfprobeCommand()]) {
      const probe = command.name === "ffprobe";
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await command.execute({ command: command.name, fs,
        args: probe
          ? ["-v", "error", "-show_packets", "-show_entries", "packet=pts,dts,duration,size,flags", "-of", "json", "/in"]
          : ["-v", "error", "-f", "mxf", "-i", "/in", "-map", "0:v:0", "-c:v", "copy", "-f", "framehash", "/out"],
        cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      if (probe) {
        assert.deepEqual(JSON.parse(Buffer.concat(stdout).toString()).packets, dts.map((value, pts) => ({
          pts, dts: value, duration: 1, size: "57", flags: "K__"
        })));
      } else {
        const lines = Buffer.from(await readFuseFile(fs, "/out")).toString().trim().split("\n");
        assert.ok(lines.includes("#tb 0: 1/25"));
        assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(field => field.trim())),
          dts.map((value, pts) => ["0", String(value), String(pts), "1", "57", hashes[pts]]));
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}
