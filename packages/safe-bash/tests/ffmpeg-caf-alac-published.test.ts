import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/caf-alac.json" with { type: "json" };

for (const frames of [257, 4105]) {
  test(`bundled FFmpeg encodes ${frames} stereo PCM frames as lossless ALAC CAF`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    const pcm = Buffer.alloc(frames * 4);
    for (let i = 0; i < frames; i++) {
      for (let ch = 0; ch < 2; ch++) {
        pcm.writeInt16LE(Math.round(6000 * Math.sin(i * 0.13 + ch * 0.7)), i * 4 + ch * 2);
      }
    }
    if (frames === 257) assert.equal(createHash("sha256").update(pcm).digest("hex"), fixture.pcmSha256);
    await writeFuseFile(fs, "/pcm", pcm);
    const encoded = await shell.exec("ffmpeg -v error -y -f s16le -ar 44100 -ac 2 -i /pcm -c:a alac -f caf /encoded");
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    const caf = Buffer.from(await readFuseFile(fs, "/encoded"));
    assert.equal(caf.toString("ascii", 0, 4), "caff");
    assert.equal(caf.toString("ascii", 28, 32), "alac");
    assert.equal(caf.readDoubleBE(20), 44100);
    assert.equal(caf.readUInt32BE(36), 0); // variable packet sizes
    assert.equal(caf.readUInt32BE(40), 4096);
    assert.equal(caf.readUInt32BE(44), 2);
    const chunks = new Map<string, Buffer>();
    for (let offset = 8; offset < caf.length;) {
      const size = Number(caf.readBigInt64BE(offset + 4));
      assert.ok(size >= 0 && size <= caf.length - offset - 12);
      chunks.set(caf.toString("ascii", offset, offset + 4), caf.subarray(offset + 12, offset + 12 + size));
      offset += 12 + size;
    }
    const cookie = chunks.get("kuki")!;
    assert.equal(cookie.toString("ascii", 4, 12), "frmaalac");
    assert.equal(cookie.toString("ascii", 16, 20), "alac");
    assert.equal(cookie.readUInt32BE(24), 4096);
    assert.equal(cookie[29], 16);
    assert.equal(cookie[33], 2);
    assert.equal(cookie.readUInt32BE(44), 44100);
    const table = chunks.get("pakt")!;
    const packets = Math.ceil(frames / 4096);
    assert.equal(table.readBigInt64BE(0), BigInt(packets));
    // FFmpeg records padded packet duration; ALAC's final frame header retains
    // the exact sample count, checked by decoding below.
    assert.equal(table.readBigInt64BE(8), BigInt(packets * 4096));
    assert.equal(table.readUInt32BE(16), 0);
    assert.equal(table.readUInt32BE(20), 0);
    let cursor = 24, dataSize = 0;
    for (let packet = 0; packet < packets; packet++) {
      let size = 0, byte: number;
      do {
        assert.ok(cursor < table.length);
        byte = table[cursor++]!;
        size = size * 128 + (byte & 127);
      } while (byte & 128);
      dataSize += size;
    }
    assert.equal(cursor, table.length);
    assert.equal(dataSize, chunks.get("data")!.length - 4);
    const decoded = await shell.exec("ffmpeg -v error -i /encoded -c:a pcm_s16le -f s16le /decoded");
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/decoded")), pcm);
  });
}

test("bundled FFmpeg retains independent ALAC CAF decoding, stream copy and PCM CAF", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/reference.caf", Buffer.from(fixture.caf, "base64"));
  for (const command of [
    "ffmpeg -v error -i /reference.caf -c:a pcm_s16le -f s16le /reference.pcm",
    "ffmpeg -v error -i /reference.caf -c:a copy -f caf /copy.caf",
    "ffmpeg -v error -i /copy.caf -c:a pcm_s16le -f s16le /copy.pcm",
    "ffmpeg -v error -f s16le -ar 44100 -ac 2 -i /reference.pcm -c:a pcm_s16be -f caf /pcm.caf",
    "ffmpeg -v error -i /pcm.caf -c:a pcm_s16le -f s16le /pcm.pcm"
  ]) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, `${command}: ${result.stderr}`);
  }
  for (const path of ["/reference.pcm", "/copy.pcm", "/pcm.pcm"]) {
    const pcm = await readFuseFile(fs, path);
    assert.equal(pcm.length, 257 * 4);
    assert.equal(createHash("sha256").update(pcm).digest("hex"), fixture.pcmSha256);
  }
});
