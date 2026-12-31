import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createOdCommand } from "./index.js";

// Exact binary32 values and recorded GNU od -An -tf4 output in locale C.
const cases = [
  [4014866, "4014866"], [4014866.25, "4014866.2"],
  [4014866.5, "4014866.5"], [4014866.75, "4014866.8"],
  [2781374, "2781374"], [2781374.25, "2781374.2"],
  [2781374.5, "2781374.5"], [2781374.75, "2781374.8"],
  [2000000, "2e+06"], [2000000.25, "2000000.2"],
  [2000000.5, "2000000.5"], [2000000.75, "2000000.8"],
  [1048576, "1048576"], [1048576.25, "1048576.2"],
  [1048576.5, "1048576.5"], [1048576.75, "1048576.8"],
] as const;

for (const format of ["f4", "fF", "f8", "fD"]) {
  for (const endian of ["little", "big"]) {
    for (const route of ["file", "byte-stream"]) for (const sign of [1, -1]) {
      test(`od ${format} rounds ${sign < 0 ? "negative" : "positive"} halfway to even in ${endian} ${route} input`, async () => {
        const size = format === "f4" || format === "fF" ? 4 : 8;
        for (const [value, expected] of cases) {
          const bytes = new Uint8Array(size);
          const view = new DataView(bytes.buffer);
          if (size === 4) view.setFloat32(0, sign * value, endian === "little");
          else view.setFloat64(0, sign * value, endian === "little");
          const original = bytes.slice();
          const fs = createMemoryFuseFileSystem();
          await writeFuseFile(fs, "/input", bytes);
          let stdout = "";
          const result = await createOdCommand().execute({
            command: "od",
            args: createCommandArguments(["-An", `-t${format}`, `--endian=${endian}`, ...(route === "file" ? ["/input"] : [])]).args,
            cwd: "/", env: {}, fs,
            stdin: (async function* () {
              const chunk = new Uint8Array(1);
              for (const byte of bytes) { chunk[0] = byte; yield chunk; }
            })(),
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write() { assert.fail("unexpected diagnostic"); } },
            signal: new AbortController().signal,
          });
          const text = (sign < 0 ? "-" : "") + (size === 4 ? expected : String(value));
          assert.equal(result.exitCode, 0, String(sign * value));
          assert.equal(stdout, ` ${text.padStart(size === 4 ? 15 : 24)}\n`, String(sign * value));
          assert.deepEqual(bytes, original);
          assert.deepEqual(await readFuseFile(fs, "/input"), original);
        }
      });
    }
  }
}
