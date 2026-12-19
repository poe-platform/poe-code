import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// FFmpeg assdec.c packets retain read order, event fields and encoded line breaks.
const bytes = new TextEncoder().encode("[Script Info]\nScriptType: v4.00+\n[Events]\n"
  + "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
  + "Dialogue: 2,0:00:01.25,0:00:02.75,Default,Reader,0010,0020,0030,,First\\Nline\n"
  + "Dialogue: 0,0:00:03.00,0:00:04.50,Default,,0,0,0,,Last & final\n");
const payloads = ["0,2,Default,Reader,0010,0020,0030,,First\\Nline", "1,0,Default,,0,0,0,,Last & final"];

test("bundled ffprobe hashes raw ASS packets through automatic and forced file and chunked stdin input", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/input", bytes);
  for (const input of ["/input", "pipe:0"]) for (const forced of [false, true]) {
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", args: ["-v", "error", ...(forced ? ["-f", "ass"] : []),
        "-show_packets", "-show_data_hash", "sha256", "-show_entries", "packet=size,data_hash", "-of", "json", input],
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
    assert.deepEqual(JSON.parse(stdout), { packets: payloads.map(payload => ({
      size: String(new TextEncoder().encode(payload).length),
      data_hash: `SHA256:${createHash("sha256").update(payload).digest("hex")}`
    })) }, label);
  }
});
