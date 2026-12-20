import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createFfprobeCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

function chunk(tag: string, data: Uint8Array): Buffer {
  const header = Buffer.alloc(8);
  header.write(tag);
  header.writeUInt32LE(data.length, 4);
  return Buffer.concat([header, data, Buffer.alloc(data.length % 2)]);
}

// FFprobe 7.0.2: three 4x2 BGR24 pictures at 4 fps declare 3 frames at
// PTS 0,1,2, or 5 frames at PTS 0,1,4. Empty AVI chunks occupy timeline slots.
for (const slots of [[true, true, true], [true, true, false, false, true]]) {
  test(`AVI declares ${slots.length} frames while counting three pictures`, async t => {
    const avih = Buffer.alloc(56);
    for (const [offset, value] of [[0, 250000], [16, slots.length], [24, 1], [32, 4], [36, 2]] as const)
      avih.writeUInt32LE(value, offset);
    const strh = Buffer.alloc(56);
    strh.write("vids");
    strh.writeUInt32LE(1, 20);
    strh.writeUInt32LE(4, 24);
    strh.writeUInt32LE(slots.length, 32);
    const strf = Buffer.alloc(40);
    strf.writeUInt32LE(40, 0);
    strf.writeUInt32LE(4, 4);
    strf.writeUInt32LE(2, 8);
    strf.writeUInt16LE(1, 12);
    strf.writeUInt16LE(24, 14);
    strf.writeUInt32LE(24, 20);
    let byteIndex = 0;
    const bytes = chunk("RIFF", Buffer.concat([
      Buffer.from("AVI "),
      chunk("LIST", Buffer.concat([Buffer.from("hdrl"), chunk("avih", avih),
        chunk("LIST", Buffer.concat([Buffer.from("strl"), chunk("strh", strh), chunk("strf", strf)]))])),
      chunk("LIST", Buffer.concat([Buffer.from("movi"), ...slots.map(present =>
        chunk("00db", present ? Uint8Array.from({ length: 24 }, () => (31 * byteIndex++ + 17) % 256) : new Uint8Array()))]))
    ]));
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in.avi", bytes);
    for (const counts of [false, true]) {
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", ...(counts ? ["-count_frames", "-count_packets"] : []),
          "-show_entries", "stream=nb_frames,nb_read_frames,nb_read_packets:format=duration", "-of", "json", "/in.avi"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(diagnostic, "");
      const probe = JSON.parse(output);
      assert.deepEqual(probe.streams, [{ nb_frames: String(slots.length),
        ...(counts ? { nb_read_frames: "3", nb_read_packets: "3" } : {}) }]);
      assert.deepEqual(probe.format, { duration: (slots.length / 4).toFixed(6) });
    }
  });
}
