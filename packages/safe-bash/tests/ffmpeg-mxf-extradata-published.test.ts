import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-matroska-copy.json" with { type: "json" };

// FFmpeg n7.0.2 extract_extradata_mpeg12 retains the sequence header and
// extensions up to the next other start code. The MXF has two 57-byte packets.
const mxfExtra = "#extradata 0,                              22, 4809ae507f48cca7661815633cb0fea807965f5c93ab40c0f0cc53b5e071b4f5";
const pcm = Buffer.from("00000100ffff0200feff0300fdff0400", "hex");

for (const { name, input, options, stream, extra, packets } of [
  { name: "MPEG-2 MXF", input: Buffer.from(fixture.mpeg2MxfHex, "hex"),
    options: ["-f", "mxf"], stream: "v", extra: mxfExtra, packets: [
      ["57", "2671ad4fd6dc2b7b040451f39bc3211b1575d3b4269c2fe962b6869761e36545"],
      ["57", "24e69ad8a05ff4f8871f29f82ee2b98e584b8474913f1ba97ffefc9510b9af59"]
    ] },
  { name: "H.264 MP4", input: readFileSync(new URL("./fixtures/ffmpeg-gray-encode.mp4", import.meta.url)),
    options: ["-f", "mov"], stream: "v",
    // SHA256 of this fixture's existing 42-byte avcC payload.
    extra: "#extradata 0,                              42, e86f54afbac0ed477e2eded1a97ef06337ff86e9c9cb6211ff12fecf2e35dfcd" },
  { name: "PCM", input: pcm, options: ["-f", "s16le", "-ar", "8000", "-ac", "1"], stream: "a",
    packets: [[String(pcm.length), createHash("sha256").update(pcm).digest("hex")]] }
]) {
  test(`bundled FFmpeg preserves ${name} extradata and packets in framehash output`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    const errors: Uint8Array[] = [];
    const result = await createFfmpegCommand().execute({ command: "ffmpeg", fs,
      args: ["-v", "error", ...options, "-i", "/in", "-map", `0:${stream}:0`,
        `-c:${stream}`, "copy", "-f", "framehash", "/out"],
      cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    assert.equal(Buffer.concat(errors).toString(), "");
    const lines = Buffer.from(await readFuseFile(fs, "/out")).toString().trim().split("\n");
    assert.deepEqual(lines.filter(line => line.startsWith("#extradata")), extra ? [extra] : []);
    if (extra) assert.ok(lines.indexOf(extra) < lines.findIndex(line => line.startsWith("#tb 0:")));
    const rows = lines.filter(line => !line.startsWith("#"));
    assert.ok(rows.length > 0);
    // DTS and packet side data are independent of initialization-byte retention.
    if (packets) assert.deepEqual(rows.map(line => line.split(",").slice(4, 6).map(field => field.trim())), packets);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}
