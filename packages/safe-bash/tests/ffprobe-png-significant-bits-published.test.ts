import assert from "node:assert/strict";
import { test } from "node:test";
import { crc32 } from "node:zlib";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFmpeg 7.0.2 results expose sBIT after decoding (-count_frames),
// but omit it during
// ordinary stream probing. tRNS suppresses significant precision in both modes.
const cases = [
  {
    "name": "0/8/same",
    "inputHex": "89504e470d0a1a0a0000000d494844520000000200000002080000000057dd52f800000001734249540598bb27240000000b49444154789c636000010000060001fe8c67c80000000049454e44ae426082",
    "precision": "5"
  },
  {
    "name": "0/8/mixed",
    "inputHex": "89504e470d0a1a0a0000000d494844520000000200000002080000000057dd52f800000001734249540776b546080000000b49444154789c636000010000060001fe8c67c80000000049454e44ae426082",
    "precision": "7"
  },
  {
    "name": "0/16/same",
    "inputHex": "89504e470d0a1a0a0000000d4948445200000002000000021000000000074d8ebb00000001734249540d9660af160000000b49444154789c6360800100000a00017f80745e0000000049454e44ae426082",
    "precision": "13"
  },
  {
    "name": "0/16/mixed",
    "inputHex": "89504e470d0a1a0a0000000d4948445200000002000000021000000000074d8ebb00000001734249540f786ece3a0000000b49444154789c6360800100000a00017f80745e0000000049454e44ae426082",
    "precision": "15"
  },
  {
    "name": "2/8/same",
    "inputHex": "89504e470d0a1a0a0000000d4948445200000002000000020802000000fdd49a7300000003734249540505051826de430000000b49444154789c6360400600000e0001a99173b10000000049454e44ae426082",
    "precision": "5"
  },
  {
    "name": "2/8/mixed",
    "inputHex": "89504e470d0a1a0a0000000d4948445200000002000000020802000000fdd49a730000000373424954050507f628bf6f0000000b49444154789c6360400600000e0001a99173b10000000049454e44ae426082",
    "precision": "7"
  },
  {
    "name": "2/16/same",
    "inputHex": "89504e470d0a1a0a0000000d4948445200000002000000021002000000ad44463000000003734249540d0d0dd0378dc10000000b49444154789c6360c00500001a0001bc3ce0410000000049454e44ae426082",
    "precision": "13"
  },
  {
    "name": "2/16/mixed",
    "inputHex": "89504e470d0a1a0a0000000d4948445200000002000000021002000000ad44463000000003734249540d0d0f3e39eced0000000b49444154789c6360c00500001a0001bc3ce0410000000049454e44ae426082",
    "precision": "15"
  },
  {
    "name": "4/8/same",
    "inputHex": "89504e470d0a1a0a0000000d4948445200000002000000020804000000d8bfc5af000000027342495405059ef344f40000000b49444154789c6360800100000a00017f80745e0000000049454e44ae426082",
    "precision": "5"
  },
  {
    "name": "4/8/mixed",
    "inputHex": "89504e470d0a1a0a0000000d4948445200000002000000020804000000d8bfc5af0000000273424954050770fd25d80000000b49444154789c6360800100000a00017f80745e0000000049454e44ae426082",
    "precision": "7"
  },
  {
    "name": "4/16/same",
    "inputHex": "89504e470d0a1a0a0000000d4948445200000002000000021004000000882f19ec00000002734249540d0d58f146ce0000000b49444154789c63604007000012000177f1fa000000000049454e44ae426082",
    "precision": "13"
  },
  {
    "name": "4/16/mixed",
    "inputHex": "89504e470d0a1a0a0000000d4948445200000002000000021004000000882f19ec00000002734249540d0fb6ff27e20000000b49444154789c63604007000012000177f1fa000000000049454e44ae426082",
    "precision": "15"
  },
  {
    "name": "6/8/same",
    "inputHex": "89504e470d0a1a0a0000000d494844520000000200000002080600000072b60d240000000473424954050505054da52df60000000b49444154789c63604007000012000177f1fa000000000049454e44ae426082",
    "precision": "5"
  },
  {
    "name": "6/8/mixed",
    "inputHex": "89504e470d0a1a0a0000000d494844520000000200000002080600000072b60d24000000047342495405050507a3ab4cda0000000b49444154789c63604007000012000177f1fa000000000049454e44ae426082",
    "precision": "7"
  },
  {
    "name": "6/16/same",
    "inputHex": "89504e470d0a1a0a0000000d49484452000000020000000210060000002226d16700000004734249540d0d0d0d4000569b0000000b49444154789c6360200400002200015eb821db0000000049454e44ae426082",
    "precision": "13"
  },
  {
    "name": "6/16/mixed",
    "inputHex": "89504e470d0a1a0a0000000d49484452000000020000000210060000002226d16700000004734249540d0d0d0fae0e37b70000000b49444154789c6360200400002200015eb821db0000000049454e44ae426082",
    "precision": "15"
  },
  {
    "name": "3/8/same",
    "inputHex": "89504e470d0a1a0a0000000d49484452000000020000000208030000004568fd1600000003734249540505051826de4300000006504c5445ff000000ff00d287ef710000000b49444154789c636000010000060001fe8c67c80000000049454e44ae426082",
    "precision": "5"
  },
  {
    "name": "3/8/mixed",
    "inputHex": "89504e470d0a1a0a0000000d49484452000000020000000208030000004568fd160000000373424954050507f628bf6f00000006504c5445ff000000ff00d287ef710000000b49444154789c636000010000060001fe8c67c80000000049454e44ae426082",
    "precision": "7"
  }
];

for (const { name, inputHex, precision } of cases) {
  test(`bundled ffprobe preserves PNG ${name} significant bits and controls`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const bytes = Buffer.from(inputHex, "hex");
    const end = 45 + bytes.readUInt32BE(33);
    await writeFuseFile(fs, "/in.png", bytes);
    await writeFuseFile(fs, "/plain.png", Buffer.concat([bytes.subarray(0, 33), bytes.subarray(end)]));
    const inputs: Array<[string, string | undefined]> = [["/in.png", precision], ["/plain.png", undefined]];
    const color = bytes[25];
    if (color === 0 || color === 2 || color === 3) {
      const length = color === 0 ? 2 : color === 2 ? 6 : 1;
      const transparency = Buffer.alloc(length + 12);
      transparency.writeUInt32BE(length);
      transparency.write("tRNS", 4);
      transparency.writeUInt32BE(crc32(transparency.subarray(4, -4)), transparency.length - 4);
      const at = color === 3 ? end + 18 : end;
      await writeFuseFile(fs, "/alpha.png", Buffer.concat([bytes.subarray(0, at), transparency, bytes.subarray(at)]));
      inputs.push(["/alpha.png", undefined]);
    }
    for (const [file, expected] of inputs) {
      for (const count of [false, true]) {
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", args: ["-v", "error", ...(count ? ["-count_frames"] : []), "-show_entries", "stream=width,bits_per_raw_sample", "-of", "json", file],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.deepEqual(JSON.parse(stdout).streams, [{ width: 2, ...(!count || expected === undefined ? {} : { bits_per_raw_sample: expected }) }], `${file}, count=${count}`);
      }
    }
  });
}
