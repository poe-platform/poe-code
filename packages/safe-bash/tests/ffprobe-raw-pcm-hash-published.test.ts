import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

const input = Buffer.from(
  "INFd0prT19QU1lHXjtjL2QjbRdyC3b/e/N854Xbis+Pw5C3mauen6OTpIete7Jvt2O4V8FLxj/LM8wn1RvaD98D4/fk6+3f8tP3x/i4AawGoAuUDIgVfBpwH2QgWClMLkAzNDQoPRxCEEcES/hM7FXgWtRfyGC8abBupHOYdIx9gIJ0h2iIXJFQlkSbOJwspSCqFKw==",
  "base64"
);

test("bundled ffprobe hashes raw s16le packets from files and seven-byte stdin chunks", async () => {
  assert.equal(input.length, 148);
  assert.equal(createHash("sha256").update(input).digest("hex"),
    "600d5e2be8bc36bb8dd2f33ae5bcb2e97db9913286127dd2261cadf15b13884f");
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.raw", input);
    for (const target of ["/input.raw", "pipe:0"]) {
      for (const hash of [undefined, "md5", "sha160", "sha224", "sha256", "sha384", "sha512"]) {
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", args: ["-v", "error", "-f", "s16le",
            ...(hash ? ["-show_data_hash", hash] : []),
            "-show_entries", "packet=pos,size,data_hash", "-of", "json", target],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {
            assert.equal(target, "pipe:0", "file input must not consume stdin");
            for (let offset = 0; offset < input.length; offset += 7) yield input.subarray(offset, offset + 7);
          } },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        const label = `${target}, hash=${hash}`;
        assert.equal(result.exitCode, 0, `${label}: ${stderr}`);
        assert.equal(stderr, "", label);
        assert.deepEqual(JSON.parse(stdout), { packets: [{ pos: "0", size: "148",
          ...(hash ? { data_hash: `${hash.toUpperCase()}:${createHash(hash === "sha160" ? "sha1" : hash).update(input).digest("hex")}` } : {})
        }] }, label);
      }
    }
  } finally {
    await fs.destroy();
  }
});

test("bundled ffprobe hashes only the selected raw PCM packet span", async () => {
  const bytes = Buffer.concat([Buffer.alloc(8192, 0xa5), input, Buffer.alloc(8192 - input.length, 0x5a), input]);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.raw", bytes);
    for (const target of ["/input.raw", "pipe:0"]) {
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", "-f", "s16le", "-show_data_hash", "sha256",
          "-read_intervals", "0%+#2", "-show_entries", "packet=pos,size,data_hash", "-of", "json", target],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          assert.equal(target, "pipe:0", "file input must not consume stdin");
          for (let offset = 0; offset < bytes.length; offset += 7) yield bytes.subarray(offset, offset + 7);
        } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(JSON.parse(stdout), { packets: [0, 8192].map(offset => ({
        pos: String(offset), size: "8192",
        data_hash: `SHA256:${createHash("sha256").update(bytes.subarray(offset, offset + 8192)).digest("hex")}`
      })) });
    }
  } finally {
    await fs.destroy();
  }
});
