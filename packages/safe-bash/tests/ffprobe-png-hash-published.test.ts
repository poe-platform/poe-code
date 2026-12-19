import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAGElEQVR4nGP4z8Dwn+E/QwMDiJazifoPADjABjCmuDG+AAAAAElFTkSuQmCC",
  "base64"
);

const sha256 = "e0dec5c114634b6658ae8192cb33b2ef026b9cc10e8ed94d9e02c8f4ad53a62e";

test("bundled ffprobe hashes the encoded PNG packet from files and seven-byte stdin chunks", async t => {
  assert.equal(png.length, 102);
  assert.equal(createHash("sha256").update(png).digest("hex"), sha256);
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in.png", png);
  for (const target of ["/in.png", "pipe:0"]) {
    for (const hash of [undefined, "md5", "sha160", "sha224", "sha256", "sha384", "sha512"]) {
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", ...(hash ? ["-show_data_hash", hash] : []),
          "-show_entries", "packet=pos,size,data_hash", "-of", "json", target],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          assert.equal(target, "pipe:0", "file input must not consume stdin");
          for (let offset = 0; offset < png.length; offset += 7) yield png.subarray(offset, offset + 7);
        } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      const label = `${target}, hash=${hash}`;
      assert.equal(result.exitCode, 0, `${label}: ${stderr}`);
      assert.equal(stderr, "", label);
      assert.deepEqual(JSON.parse(stdout), { packets: [{ pos: "0", size: "102",
        ...(hash ? { data_hash: `${hash.toUpperCase()}:${createHash(hash === "sha160" ? "sha1" : hash).update(png).digest("hex")}` } : {})
      }] }, label);
    }
  }
});

test("bundled ffprobe excludes the next PNG packet when hashing a selected packet", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Buffer.concat([png, png]);
  await writeFuseFile(fs, "/in.png", input);
  for (const target of ["/in.png", "pipe:0"]) {
    for (const fields of ["pos,size,data_hash", "size"]) {
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", "-show_data_hash", "sha256",
          "-read_intervals", "%+#1", "-show_entries", `packet=${fields}`, "-of", "json", target],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          assert.equal(target, "pipe:0", "file input must not consume stdin");
          for (let offset = 0; offset < input.length; offset += 7) yield input.subarray(offset, offset + 7);
        } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(JSON.parse(stdout), { packets: [fields === "size" ? { size: "102" }
        : { pos: "0", size: "102", data_hash: `SHA256:${sha256}` }] });
    }
  }
});
