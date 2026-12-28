import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createGrepCommand } from "./index.js";
import cases from "./count-delimiter-cases.json" with { type: "json" };
import expected from "./count-delimiter-native.json" with { type: "json" };

// Recorded GNU grep 3.11 bytes in the C locale. Counts end in LF even with -z;
// matching records and -Z filenames retain their NUL separators.
for (const [id, row] of cases.entries()) for (const chunkSize of [1, 65536]) {
  test(`grep count delimiters ${JSON.stringify(row.args)}, chunk ${chunkSize}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const [name, hex] of Object.entries(row.files)) {
        await writeFuseFile(fs, `/${name}`, Buffer.from(hex!, "hex"));
      }
      const stdout: Buffer[] = [], stderr: Buffer[] = [];
      const input = Buffer.from(row.inputHex, "hex");
      const values = createCommandArguments(row.args);
      const result = await createGrepCommand().execute({
        command: "grep", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C" }, fs,
        stdin: (async function* () {
          for (let offset = 0; offset < input.length; offset += chunkSize) yield input.subarray(offset, offset + chunkSize);
        })(),
        stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
        stderr: { async write(bytes) { stderr.push(Buffer.from(bytes)); } },
        signal: new AbortController().signal,
      });
      assert.deepEqual({
        exitCode: result.exitCode,
        stdout: Buffer.concat(stdout).toString("hex"),
        stderr: Buffer.concat(stderr).toString(),
      }, expected[id]);
    } finally {
      await fs.destroy();
    }
  });
}
