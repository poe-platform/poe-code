import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { createFfmpegCommand } from "./index.js";

// Recorded native FFmpeg 9.0.2 default-compand output for the fixture below.
// Compare every double within 8e-15 (observed native/JS difference < 7e-15),
// well below float32 or PCM16 rounding, while keeping final PCM16 bytes exact.
const doubleReference = readFileSync(new URL("./fixtures/compand-ashowinfo.f64le", import.meta.url));

function checksum(bytes: Buffer): string {
  const compressed = deflateSync(bytes);
  const adler = compressed.readUInt32BE(compressed.length - 4);
  // zlib seeds Adler-32 with 1; FFmpeg seeds it with 0.
  const low = ((adler & 0xffff) + 65520) % 65521;
  const high = ((adler >>> 16) - bytes.length % 65521 + 65521) % 65521;
  return (high * 65536 + low).toString(16).padStart(8, "0").toUpperCase();
}

// PCM16, identity-curve double, and unfiltered references verified with native FFmpeg 7.0.2.
for (const graph of [false, true]) {
  for (const [filter, format, references, pcmHash] of [
    ["compand,ashowinfo", "dblp", [], "8c2a7655f5dbb495c4cb39bde729002e9027d0acdd49f59c8dea73ce3b76d025"],
    ["compand,anull,ashowinfo", "dblp", [], "8c2a7655f5dbb495c4cb39bde729002e9027d0acdd49f59c8dea73ce3b76d025"],
    ["compand=points=-80/-80|0/0,ashowinfo", "dblp", [
      ["37B263C3", "02BCCC5B C54D9759"], ["3AAF4345", "665B791B B2B7CA1B"],
      ["B00C9FB3", "BEE009E7 77DB95CC"], ["3AD8C387", "E78D44D8 268C7EAF"]
    ], "9235c4da23d9a4bed366b693ed892ba7e3a3cb9dc06deb42d74e8edcb576991a"],
    ["compand,aformat=f=s16,ashowinfo", "s16", [
      ["01A9FDD1", "01A9FDD1"], ["8893F9EB", "8893F9EB"],
      ["7E1EFB6E", "7E1EFB6E"], ["5C058512", "5C058512"]
    ], "8c2a7655f5dbb495c4cb39bde729002e9027d0acdd49f59c8dea73ce3b76d025"],
    ["ashowinfo", "s16", [
      ["CED0FD68", "CED0FD68"], ["8AD1FB67", "8AD1FB67"],
      ["653301C7", "653301C7"], ["9AA184A9", "9AA184A9"]
    ], "9235c4da23d9a4bed366b693ed892ba7e3a3cb9dc06deb42d74e8edcb576991a"]
  ] as const) it(`${filter} reports intermediate samples before PCM16 output (${graph ? "graph" : "simple"})`, async () => {
    const levels = [200, 1000, 21000, 8000, 100, 25000, 400];
    const channels = [0, 3].map(offset => Float64Array.from({ length: 1603 }, (_, i) =>
      (i % 6 < 3 ? 1 : -1) * levels[(Math.floor(i / 117) + offset) % levels.length]! / 32768));
    const fs = Volume.fromJSON({});
    fs.writeFileSync("/in.wav", encodeWav({ sampleRate: 8000, channels }));
    const expectedChecksums: (readonly string[])[] = [...references];
    for (const outputFormat of references.length === 0 ? ["f64le", "s16le"] : ["s16le"]) {
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-y", "-v", "info", "-i", "/in.wav", ...(graph
          ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]), "-f", outputFormat, "/out.pcm"],
        cwd: "/", env: {}, signal: new AbortController().signal,

        stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(b: Uint8Array) { stderr += new TextDecoder().decode(b); } }
      } as never, fs);
      assert.equal(result.exitCode, 0, stderr);
      const lines = stderr.trim().split("\n");
      assert.equal(lines.length, 4);
      const output = fs.readFileSync("/out.pcm") as Buffer;
      if (outputFormat === "f64le") {
        assert.equal(output.length, 1603 * 2 * 8);
        assert.equal(output.length, doubleReference.length);
        for (let offset = 0; offset < output.length; offset += 8) {
          assert.ok(Math.abs(output.readDoubleLE(offset) - doubleReference.readDoubleLE(offset)) <= 8e-15,
            `intermediate sample ${offset / 8} differs from native FFmpeg`);
        }
        for (let n = 0; n < 4; n++) {
          const planes = [0, 1].map(channel => {
            const bytes = Buffer.alloc((n === 3 ? 67 : 512) * 8);
            for (let i = 0; i < bytes.length / 8; i++) {
              const offset = ((n * 512 + i) * 2 + channel) * 8;
              output.copy(bytes, i * 8, offset, offset + 8);
            }
            return bytes;
          });
          expectedChecksums.push([checksum(Buffer.concat(planes)), planes.map(checksum).join(" ")]);
        }
      }
      for (const [n, [sum, planeSums]] of expectedChecksums.entries()) {
        assert.equal(lines[n],
          `[ashowinfo] n:${n} pts:${n * 512} pts_time:${n * 0.064} fmt:${format} channels:2 chlayout:stereo rate:8000 nb_samples:${n === 3 ? 67 : 512} checksum:${sum} plane_checksums: [ ${planeSums} ]`);
      }
      if (outputFormat === "s16le") assert.equal(createHash("sha256").update(output).digest("hex"), pcmHash);
    }
  });
}
