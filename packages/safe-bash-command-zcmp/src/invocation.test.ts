import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createZcmpCommand } from "./index.js";

// GNU gzip 1.12 zdiff rejects the third file before opening inputs. The
// diagnostic uses the command basename here, as in other zcmp diagnostics.
for (const { name, args, exitCode, stderr = "", stdinReads = 0, env = {} } of [
  { name: "rejects one positional skip", args: ["a.gz", "b", "0"], exitCode: 2, stderr: "zcmp: extra operand '0'\n" },
  { name: "rejects two positional skips even in silent mode", args: ["-s", "a.gz", "b", "0", "0"], exitCode: 2, stderr: "zcmp: extra operand '0'\n" },
  { name: "rejects extra operands before reading stdin", args: ["-", "-", "0"], exitCode: 2, stderr: "zcmp: extra operand '0'\n" },
  { name: "rejects extra operands before opening missing files", args: ["missing.gz", "missing", "extra"], exitCode: 2, stderr: "zcmp: extra operand 'extra'\n" },
  { name: "preserves the first extra operand after --", args: ["--", "a.gz", "b", "-extra", "fourth"], exitCode: 2, stderr: "zcmp: extra operand '-extra'\n" },
  { name: "accepts two files with separate option values", args: ["-i", "0", "-n", "3", "a.gz", "b"], exitCode: 0 },
  { name: "accepts two files with attached option values", args: ["--ignore-initial=0", "--bytes=3", "a.gz", "b"], exitCode: 0 },
  { name: "accepts explicit stdin", args: ["a.gz", "-"], exitCode: 0, stdinReads: 1 },
  { name: "keeps comparison inside the sandbox regardless of CMP", args: ["-s", "a.gz", "different"], env: { CMP: "true" }, exitCode: 1 },
]) {
  test(`zcmp ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const files = { "a.gz": gzipSync("hi\n"), b: Buffer.from("hi\n"), different: Buffer.from("ho\n") };
    let stdout = "", diagnostic = "", reads = 0;
    try {
      for (const [name, bytes] of Object.entries(files)) await writeFuseFile(fs, `/${name}`, bytes);
      const carrier = createCommandArguments(args);
      const result = await createZcmpCommand().execute({
        command: "zcmp", args: carrier.args, argumentValues: carrier, fs, cwd: "/", env,
        stdin: { async *[Symbol.asyncIterator]() { reads++; yield Buffer.from("hi\n"); } },
        signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stdout, stderr: diagnostic, stdinReads: reads }, { exitCode, stdout: "", stderr, stdinReads });
      for (const [name, bytes] of Object.entries(files)) assert.deepEqual(await readFuseFile(fs, `/${name}`), new Uint8Array(bytes));
    } finally { await fs.destroy(); }
  });
}
