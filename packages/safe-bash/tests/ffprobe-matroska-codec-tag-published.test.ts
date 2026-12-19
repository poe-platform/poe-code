import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

test("bundled ffprobe reports native Matroska video tags from files and chunked stdin", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createFfprobeCommand();
  try {
    for (const [fixture, codec, width, height, tag, hex] of [
      ["vp8-field-top.mkv", "vp8", 64, 32, "[0][0][0][0]", "0x0000"],
      ["display-unit-ratio.mkv", "h264", 64, 48, "[0][0][0][0]", "0x0000"],
      ["vp9-hdr.webm", "vp9", 32, 24, "[0][0][0][0]", "0x0000"],
      ["dash-vp9-profile2-10.webm", "vp9", 32, 24, "[0][0][0][0]", "0x0000"],
      ["dash-vp9-profile3-12.webm", "vp9", 32, 24, "[0][0][0][0]", "0x0000"],
      ["flv1.mkv", "flv1", 64, 48, "FLV1", "0x31564c46"],
      ["packet-positions-faststart.mp4", "h264", 32, 24, "avc1", "0x31637661"]
    ] as const) {
      const bytes = readFileSync(new URL(`../../mp4-ast/src/fixtures/${fixture}`, import.meta.url));
      await writeFuseFile(fs, `/${fixture}`, bytes);
      for (const input of [`/${fixture}`, "-"]) {
        let stdout = "", stderr = "";
        const result = await command.execute({
          command: "ffprobe", args: ["-v", "error", "-select_streams", "v", "-of", "json",
            "-show_entries", "stream=codec_name,codec_tag_string,codec_tag,width,height:format=format_name", input],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: { async *[Symbol.asyncIterator]() {
            if (input === "-") for (let offset = 0; offset < bytes.length; offset += 127) yield bytes.subarray(offset, offset + 127);
          } },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, `${fixture} ${input}: ${stderr}`);
        assert.equal(stderr, "");
        const report = JSON.parse(stdout);
        assert.equal(report.streams.length, 1);
        for (const [field, value] of Object.entries({ codec_name: codec, codec_tag_string: tag, codec_tag: hex, width, height })) {
          assert.equal(report.streams[0][field], value, `${fixture} ${input}: ${field}`);
        }
        assert.equal(report.format.format_name, fixture.endsWith(".mp4") ? "mov,mp4,m4a,3gp,3g2,mj2" : "matroska,webm");
      }
    }
  } finally {
    await fs.destroy();
  }
});
