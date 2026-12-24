import assert from "node:assert/strict";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "safe-bash-command-ffprobe/media";
import { createFfmpegCommand } from "./index.js";
import fixture from "./fixtures/mxf-decode-delay.json" with { type: "json" };

// FFmpeg n7: two 57-byte MPEG-2 I pictures at 25 fps. The sequence
// extension's low_delay flag controls decode delay even without B pictures.
for (const { lowDelay, dts, hashes } of fixture.cases) {
  for (const probe of [false, true]) {
    it(`${probe ? "ffprobe" : "ffmpeg"} preserves MXF MPEG-2 timing and payloads (low_delay=${Number(lowDelay)})`, async t => {
      const input = gunzipSync(Buffer.from(fixture.inputGzip, "base64"));
      if (lowDelay) {
        input[6185] = input[6185]! | 0x80;
        input[7209] = input[7209]! | 0x80;
      }
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/in", input);
      const command = probe ? createFfprobeCommand() : createFfmpegCommand();
      let stdout = "", stderr = "";
      const args = probe
        ? ["-v", "error", "-show_packets", "-show_entries", "packet=pts,dts,duration,size,flags", "-of", "json", "/in"]
        : ["-v", "error", "-f", "mxf", "-i", "/in", "-map", "0:v:0", "-c:v", "copy", "-f", "framehash", "/out"];
      const result = await command.execute({ command: command.name, ...createCommandArguments(args), fs,
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      if (probe) {
        assert.deepEqual(JSON.parse(stdout).packets, dts.map((value, pts) => ({
          pts, dts: value, duration: 1, size: "57", flags: "K__"
        })));
      } else {
        const lines = Buffer.from(await readFuseFile(fs, "/out")).toString().trim().split("\n");
        assert.ok(lines.includes("#tb 0: 1/25"));
        assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(field => field.trim())),
          dts.map((value, pts) => ["0", String(value), String(pts), "1", "57", hashes[pts]]));
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    });
  }
}
