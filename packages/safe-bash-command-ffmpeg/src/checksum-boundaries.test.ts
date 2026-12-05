import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {crc32} from "node:zlib";
import {it} from "node:test";
import {Volume} from "memfs";
import {createFfmpegCommand} from "./index.js";

const frames = [0, 1].map(frame => Uint8Array.from({length: 258 * 256 * 3 / 2}, (_, index) => index * 37 + frame * 83));
const input = Buffer.concat([Buffer.from("YUV4MPEG2 W258 H256 F2:1 Ip A1:1 C420jpeg\n"),
  ...frames.flatMap(frame => [Buffer.from("FRAME\n"), frame])]);

for (const algorithm of ["adler32", "CRC32", "MD5", "SHA160", "SHA224", "SHA256", "SHA384", "SHA512", "SHA512/224", "SHA512/256"]) {
  for (const format of ["hash", "streamhash", "framehash"]) {
    it(`${format} ${algorithm} preserves packet and transfer boundaries`, async () => {
      const fs = Volume.fromJSON({"/in.y4m": input});
      let stdout = "", stderr = "";
      const result = await createFfmpegCommand().execute({
        args: ["-v", "error", "-i", "/in.y4m", "-hash", algorithm, "-f", format, "-"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        fs: {
          async readFile(path: string) { return fs.readFileSync(path); },
          async stat(path: string) { return fs.statSync(path); }
        },
        stdin: (async function* () {})(),
        stdout: {async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); }},
        stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}
      } as never);
      assert.equal(result.exitCode, 0, stderr);
      // Python zlib.adler32 oracle for each frame and their concatenation.
      const digest = (bytes: Uint8Array) => algorithm === "adler32"
        ? bytes.length > frames[0]!.length ? "41cf9390" : bytes[0] === 0 ? "8645c9c1" : "9b9ac9c1"
        : algorithm === "CRC32"
        ? crc32(bytes).toString(16).padStart(8, "0")
        : createHash(algorithm === "SHA160" ? "sha1" : algorithm.toLowerCase().replace("/", "-")).update(bytes).digest("hex");
      if (format === "framehash") {
        assert.ok(stdout.includes(`#hash: ${algorithm}\n`));
        assert.deepEqual(stdout.trim().split("\n").filter(line => !line.startsWith("#"))
          .map(line => line.split(",").map(field => field.trim())), frames.map((frame, index) =>
          ["0", String(index), String(index), "1", String(frame.length), digest(frame)]));
      } else {
        assert.equal(stdout, `${format === "streamhash" ? "0,v," : ""}${algorithm}=${digest(Buffer.concat(frames))}\n`);
      }
      assert.deepEqual(fs.readFileSync("/in.y4m"), input);
    });
  }
}
