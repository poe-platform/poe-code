import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import cases from "./fixtures/webp-exif.json" with { type: "json" };

async function probe(bytes: Buffer, entries: string) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.webp", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: {
      maxInputBytes: bytes.length, maxOutputBytes: 8192
    } }).execute({
      command: "ffprobe", args: ["-v", "error", "-show_entries", entries, "-of", "json", "/in.webp"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(part) { stdout += new TextDecoder().decode(part); } },
      stderr: { async write(part) { stderr += new TextDecoder().decode(part); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    return JSON.parse(stdout);
  } finally {
    await fs.destroy();
  }
}

// Recorded FFprobe 5.1.4 output for VP8/VP8L, both TIFF byte orders, and ICCP + EXIF.
for (const { name, input, expected } of cases) {
  test(`bundled ffprobe reads WebP EXIF ${name}`, async () => {
    assert.deepEqual(await probe(Buffer.from(input, "base64"), "frame=width:frame_tags"), expected);
  });
}

for (const codec of ["exact", "lossy"]) {
  test(`bundled ffprobe keeps ${codec} WebP EXIF and ICC on frames without changing streams`, async () => {
    const fixture = cases.find(item => item.name === `${codec}/both/be/tags`)!;
    const bytes = Buffer.from(fixture.input, "base64");
    const chunks = [bytes.subarray(0, 12)];
    for (let offset = 12; offset < bytes.length;) {
      const size = bytes.readUInt32LE(offset + 4);
      const end = offset + 8 + size + (size & 1);
      const type = bytes.toString("ascii", offset, offset + 4);
      if (type !== "EXIF" && type !== "ICCP") chunks.push(bytes.subarray(offset, end));
      offset = end;
    }
    const plain = Buffer.concat(chunks);
    plain.writeUInt32LE(plain.length - 8, 4);
    plain[20] = 0; // VP8X: remove the EXIF and ICC flags along with their chunks.
    const entries = "frame=width:frame_tags:frame_side_data:stream";
    const tagged = await probe(bytes, entries);
    const untagged = await probe(plain, entries);
    assert.deepEqual(tagged.frames, [{
      width: 16, tags: { Make: "Studio" },
      side_data_list: [{ side_data_type: "ICC profile", size: 2576 }]
    }]);
    assert.deepEqual(untagged.frames, [{ width: 16 }]);
    assert.deepEqual(tagged.streams, untagged.streams);
    assert.equal(tagged.streams.length, 1);
    assert.equal(tagged.streams[0].codec_name, "webp");
  });
}
