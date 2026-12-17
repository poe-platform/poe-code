import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createZcmpCommand } from "./index.js";

const plain = Buffer.from("hi\n");
const gzip = gzipSync(plain);

// GNU gzip 1.12 zdiff selects gzip -cdfq by filename in the two-file form,
// but uses gzip -cd and an untouched counterpart in the single-file form.
for (const { name, args, files, stdin = plain, exitCode, error = "" } of [
  { name: "keeps gzip bytes raw without a recognized suffix", args: ["-s", "a.bin", "b"], files: { "a.bin": gzip, b: plain }, exitCode: 1 },
  { name: "leaves an uppercase GZ suffix raw", args: ["-s", "a.GZ", "b"], files: { "a.GZ": gzip, b: plain }, exitCode: 1 },
  { name: "recognizes GNU gz suffixes with trailing characters", args: ["-s", "a.gz-backup", "b"], files: { "a.gz-backup": gzip, b: plain }, exitCode: 0 },
  { name: "compares identical raw archives", args: ["-s", "a.bin", "b.bin"], files: { "a.bin": gzip, "b.bin": gzip }, exitCode: 0 },
  { name: "decodes only the suffixed operand", args: ["-s", "a.gz", "b.bin"], files: { "a.gz": gzip, "b.bin": gzip }, exitCode: 1 },
  { name: "decodes a suffixed second operand", args: ["-s", "a", "b.gz"], files: { a: plain, "b.gz": gzip }, exitCode: 0 },
  { name: "decodes stdin regardless of suffix", args: ["-s", "a", "-"], files: { a: plain }, stdin: gzip, exitCode: 0 },
  { name: "allows plain suffixed files with two operands", args: ["-s", "a.gz", "b"], files: { "a.gz": plain, b: plain }, exitCode: 0 },
  { name: "keeps the inferred counterpart raw", args: ["-s", "a.gz"], files: { "a.gz": gzip, a: gzip }, exitCode: 1 },
  { name: "keeps a suffixed inferred counterpart raw", args: ["-s", "a.gz.gz"], files: { "a.gz.gz": gzip, "a.gz": gzip }, exitCode: 1 },
  { name: "strictly decodes the single operand", args: ["-s", "a.gz"], files: { "a.gz": plain, a: plain }, exitCode: 2, error: "not in gzip format" },
  { name: "rejects an empty single archive", args: ["-s", "a.gz"], files: { "a.gz": Buffer.alloc(0), a: Buffer.alloc(0) }, exitCode: 2, error: "unexpected end of file" },
  { name: "compares a valid archive to its inferred counterpart", args: ["-s", "a.gz"], files: { "a.gz": gzip, a: plain }, exitCode: 0 },
]) {
  test(`zcmp ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const [name, bytes] of Object.entries(files)) await writeFuseFile(fs, `/${name}`, bytes!);
      const carrier = createCommandArguments(args);
      let stdout = "", stderr = "";
      const result = await createZcmpCommand().execute({
        command: "zcmp", args: carrier.args, argumentValues: carrier, fs, cwd: "/", env: {},
        stdin: toByteSource(stdin), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, exitCode, stderr);
      assert.equal(stdout, "");
      if (error) assert.ok(stderr.includes(error), stderr);
      else assert.equal(stderr, "");
      for (const [name, bytes] of Object.entries(files)) assert.deepEqual(await readFuseFile(fs, `/${name}`), new Uint8Array(bytes!));
    } finally { await fs.destroy(); }
  });
}
