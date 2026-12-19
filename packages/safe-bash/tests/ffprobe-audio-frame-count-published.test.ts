import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

const fixtures: { name: string; format: string; bytes: Uint8Array }[] = [];

for (const bits of [8, 16]) {
  const header = Buffer.from("437265617469766520566f6963652046696c651a1a0014011f11", "hex");
  const channels = bits === 8 ? 1 : 2;
  const payload = Buffer.alloc(37 * channels * bits / 8);
  const block = Buffer.alloc(bits === 8 ? 6 : 16);
  block[0] = bits === 8 ? 1 : 9;
  block.writeUIntLE(payload.length + block.length - 4, 1, 3);
  if (bits === 8) {
    block[4] = 131; // VOC time constant for 8000 Hz.
  } else {
    block.writeUInt32LE(8000, 4);
    block[8] = bits;
    block[9] = channels;
    block.writeUInt16LE(4, 10);
  }
  fixtures.push({ name: `VOC PCM${bits}`, format: "voc",
    bytes: Buffer.concat([header, block, payload, Buffer.from([0])]) });
}

for (const littleEndian of [false, true]) {
  for (const floatingPoint of [false, true]) {
    const bits = floatingPoint ? 32 : 16;
    const ircam = Buffer.alloc(1024 + 37 * 2 * bits / 8);
    const view = new DataView(ircam.buffer, ircam.byteOffset, ircam.byteLength);
    view.setUint32(0, 0x0001a364, littleEndian);
    view.setFloat32(4, 8000, littleEndian);
    view.setUint32(8, 2, littleEndian);
    view.setUint32(12, floatingPoint ? 4 : 2, littleEndian);
    fixtures.push({ name: `IRCAM ${bits}-bit littleEndian=${littleEndian}`, format: "ircam", bytes: ircam });

    // CAF declares sample frames even when the payload fits in one packet.
    const caf = Buffer.alloc(68 + 37 * 2 * bits / 8);
    caf.write("caff");
    caf.writeUInt16BE(1, 4);
    caf.write("desc", 8);
    caf.writeBigUInt64BE(32n, 12);
    caf.writeDoubleBE(8000, 20);
    caf.write("lpcm", 28);
    caf.writeUInt32BE((floatingPoint ? 1 : 0) | (littleEndian ? 2 : 0), 32);
    caf.writeUInt32BE(2 * bits / 8, 36);
    caf.writeUInt32BE(1, 40);
    caf.writeUInt32BE(2, 44);
    caf.writeUInt32BE(bits, 48);
    caf.write("data", 52);
    caf.writeBigUInt64BE(BigInt(caf.length - 64), 56);
    fixtures.push({ name: `CAF ${bits}-bit littleEndian=${littleEndian}`, format: "caf", bytes: caf });
  }
  for (const channels of [1, 2]) {
    const bytes = Buffer.alloc(1024 + 37 * channels * 2);
    bytes.write(`NIST_1A\n   1024\nchannel_count -i ${channels}\nsample_count -i 37\n` +
      `sample_rate -i 8000\nsample_n_bytes -i 2\nsample_byte_format -s2 ${littleEndian ? "01" : "10"}\n` +
      "sample_coding -s3 pcm\nend_head\n");
    fixtures.push({ name: `NIST ${channels}-channel littleEndian=${littleEndian}`, format: "nistsphere", bytes });
  }
}

for (const { name, format, bytes } of fixtures) for (const route of ["file", "stdin", "explicit"])
for (const count of [false, true]) {
  test(`bundled ffprobe separates declared and counted frames: ${name}, ${route}, count=${count}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const filename = `/in.${format}`;
      if (route !== "stdin") await writeFuseFile(fs, filename, bytes);
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", ...(route === "explicit" ? ["-f", format] : []),
          ...(count ? ["-count_frames", "-count_packets"] : []), "-show_entries",
          "stream=nb_frames,nb_read_frames,nb_read_packets", "-of", "json", route === "stdin" ? "pipe:0" : filename],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          if (route === "stdin") for (let offset = 0; offset < bytes.length; offset += 13)
            yield bytes.subarray(offset, offset + 13);
        } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(JSON.parse(stdout).streams, [{
        ...(format === "caf" ? { nb_frames: "37" } : {}),
        ...(count ? { nb_read_frames: "1", nb_read_packets: "1" } : {})
      }]);
    } finally {
      await fs.destroy();
    }
  });
}
