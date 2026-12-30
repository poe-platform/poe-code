import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createZgrepCommand } from "./index.js";

// Recorded GNU grep 3.11 / gzip 1.12 zgrep results in LC_ALL=C.
for (const [input, args, stdout, exitCode, report] of [
  ["hit\0", ["-x", "hit"], "", 0, true],
  ["left\0hit\0right\n", ["-E", "^hit$"], "", 0, true],
  ["hit\0right\n", ["-Fx", "hit"], "", 0, true],
  ["left\0hit\n", ["-qx", "hit"], "", 0, false],
  ["left\0hit\n", ["-lx", "hit"], "data\n", 0, false],
  ["left\0hit\n", ["-Lx", "hit"], "", 0, false],
  ["left\0hit\n", ["-cx", "hit"], "1\n", 0, false],
  ["left\0hit\n", ["-ax", "hit"], "", 1, false],
  ["left\0hit\n", ["-Ix", "hit"], "", 1, false],
  ["left\nhit\nright\n", ["-x", "hit"], "hit\n", 0, false],
  ["left hit right\n", ["-Lx", "hit"], "data\n", 1, false],
] as const) {
  for (const compressed of [false, true]) {
    for (const file of [false, true]) test(`zgrep binary boundaries ${JSON.stringify([input, args, compressed, file])}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const bytes = compressed ? gzipSync(input) : Buffer.from(input);
      const name = file ? "data" : "(standard input)";
      let out = "", err = "";
      try {
        await writeFuseFile(fs, "/data", bytes);
        const result = await createZgrepCommand().execute({
          command: "zgrep", args: [...args, ...(file ? ["data"] : [])], cwd: "/", env: { LC_ALL: "C" }, fs,
          stdin: (async function* () { for (let offset = 0; offset < bytes.length; offset++) yield bytes.subarray(offset, offset + 1); })(),
          signal: new AbortController().signal,
          stdout: { async write(bytes) { out += Buffer.from(bytes).toString(); } },
          stderr: { async write(bytes) { err += Buffer.from(bytes).toString(); } },
        });
        assert.deepEqual({ exitCode: result.exitCode, stdout: out, stderr: err }, {
          exitCode, stdout: stdout.replace("data", file ? "data" : "-"), stderr: report ? `zgrep: ${name}: binary file matches\n` : "",
        });
        assert.deepEqual(await readFuseFile(fs, "/data"), new Uint8Array(bytes));
      } finally { await fs.destroy(); }
    });
  }
}
