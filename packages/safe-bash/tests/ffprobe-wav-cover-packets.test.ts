import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// PCM16 mono, 800 samples at 8 kHz, with a 270-byte 16×8 JPEG in ID3v2.3 APIC.
// Packet fields follow FFprobe 7.0.2; hashes cover the JPEG and PCM payloads only.
const input = readFileSync(new URL("./fixtures/wav-jpeg-cover.wav", import.meta.url));
const chunkEnd = 44 + input.readUInt32LE(40) + (input.readUInt32LE(40) & 1);
const picture = { stream_index: 1, size: "270", flags: "K__",
  data_hash: "SHA256:456adb299dfb5e46f24b84990eec6cb4c09d27ce449cc2e86c4fa492df2e3e86" };
const pcm = [
  { stream_index: 0, size: "1024", flags: "K__",
    data_hash: "SHA256:5f70bf18a086007016e948b04aed3b82103a36bea41755b6cddfaf10ace3c6ef" },
  { stream_index: 0, size: "576", flags: "K__",
    data_hash: "SHA256:1a0295f4bf5986c5f74eca9153a6a4cb10b073a01a76ba4a457fd862c78966a4" }
];

for (const cover of [false, true]) for (const afterData of [false, true]) for (const explicit of [false, true]) {
  test(`bundled ffprobe WAV packets: cover=${cover}, trailing=${afterData}, forced=${explicit}`, async t => {
    // Replace APIC with a title-only ID3v2.3 TIT2 frame for the no-artwork control.
    const id3 = cover ? input.subarray(36, chunkEnd)
      : Buffer.from("494433201a0000004944330300000000001054495432000000060000005469746c65", "hex");
    const audio = input.subarray(chunkEnd);
    const bytes = Buffer.concat([input.subarray(0, 36), ...(afterData ? [audio, id3] : [id3, audio])]);
    bytes.writeUInt32LE(bytes.length - 8, 4);
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in.wav", bytes);
    const read = fs.read.bind(fs);
    t.mock.method(fs, "read", async (...args: Parameters<typeof fs.read>) => {
      assert.ok(args[3] <= 65536, "filesystem reads remain bounded");
      return read(...args);
    });
    for (const selection of ["v", "a", ""]) {
      let stdout = "", stderr = "", charged = 0;
      const result = await createFfprobeCommand({ limits: { maxInputBytes: bytes.length, maxOutputBytes: 8192 } }).execute({
        command: "ffprobe", args: ["-v", "error", ...(explicit ? ["-f", "wav"] : []),
          ...(selection ? ["-select_streams", selection] : []), "-show_entries", "packet=stream_index,size,flags,data_hash",
          "-show_data_hash", "sha256", "-of", "json", "/in.wav"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        inputBudget: { maxBytes: bytes.length, check(total) {
          assert.ok(total <= bytes.length, "cover bytes must not be charged again during packet output");
          charged = total;
        } },
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(charged, bytes.length);
      assert.deepEqual(JSON.parse(stdout), { packets: [
        ...(cover && selection !== "a" ? [picture] : []), ...(selection !== "v" ? pcm : [])
      ] }, `stream selection: ${selection || "all"}`);
    }
  });
}
