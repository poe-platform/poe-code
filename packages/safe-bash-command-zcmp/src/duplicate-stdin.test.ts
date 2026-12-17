import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createZcmpCommand } from "./index.js";

const valid = gzipSync("hi\n");
const corrupt = Buffer.from(valid);
corrupt[corrupt.length - 8] = corrupt[corrupt.length - 8]! ^ 1;

// GNU gzip 1.12 zdiff's -,- branch runs gzip -cdfq and promotes any
// decoder failure to status 2, even though cmp treats shared stdin as equal.
for (const { name, bytes, options = [], maxDecodedBytes = 3, exitCode, diagnostic = "" } of [
  { name: "valid gzip", bytes: valid, exitCode: 0 },
  { name: "plain input", bytes: Buffer.from("hi\n"), exitCode: 0 },
  { name: "corrupt gzip trailer", bytes: corrupt, exitCode: 2, diagnostic: "incorrect data check (CRC)" },
  { name: "truncated gzip trailer", bytes: valid.subarray(0, -4), exitCode: 2, diagnostic: "unexpected end of file" },
  { name: "silent corrupt gzip", bytes: corrupt, options: ["-s"], exitCode: 2, diagnostic: "incorrect data check (CRC)" },
  { name: "zero comparison bytes", bytes: corrupt, options: ["-n", "0"], exitCode: 2, diagnostic: "incorrect data check (CRC)" },
  { name: "decoded byte limit", bytes: valid, maxDecodedBytes: 2, exitCode: 2, diagnostic: "EFBIG: decompression decoded byte limit exceeded" },
]) {
  test(`zcmp validates duplicate stdin: ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const original = Buffer.from(bytes);
    const args = createCommandArguments([...options, "-", "-"]);
    let stdout = "", stderr = "", reads = 0;
    try {
      const result = await createZcmpCommand({ maxDecodedBytes }).execute({
        command: "zcmp", args: args.args, argumentValues: args, fs, cwd: "/", env: {},
        stdin: { async *[Symbol.asyncIterator]() { reads++; yield bytes; } },
        signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, exitCode, stderr);
      assert.equal(stdout, "");
      assert.equal(stderr, diagnostic ? `zcmp: ${diagnostic}\n` : "");
      assert.equal(reads, 1);
      assert.deepEqual(bytes, original);
    } finally { await fs.destroy(); }
  });
}
