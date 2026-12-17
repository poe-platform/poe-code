import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createLineEndingExecutor } from "./command.js";

for (const direction of ["dos2unix", "unix2dos"] as const) {
  for (const endian of ["le", "be"] as const) {
    for (const chunkSize of [1, 4096]) {
      for (const mode of ["stdin", "oldfile", "newfile"] as const) {
        for (const keepUtf16 of [false, true]) {
          test(`${direction}: incomplete UTF-16${endian}, chunk=${chunkSize}, ${mode}, keep=${keepUtf16}`, async context => {
            const fs = createMemoryFuseFileSystem();
            context.after(() => fs.destroy());
            const input = Buffer.from([0xff, 0xfe, 65, 0, 66]);
            if (endian === "be") { input[0] = 0xfe; input[1] = 0xff; input[2] = 0; input[3] = 65; }
            await writeFuseFile(fs, "/input", input);
            await writeFuseFile(fs, "/output", Buffer.from("existing"));
            const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
            const result = await createLineEndingExecutor(direction, { limits: { chunkSize } })({
              command: direction,
              args: ["-r", ...(keepUtf16 ? ["-u"] : []), ...(mode === "stdin" ? [] : mode === "oldfile" ? ["input"] : ["-n", "input", "output"])],
              fs, cwd: "/", env: { LC_ALL: "C.UTF-8" }, signal: new AbortController().signal,
              stdin: { async *[Symbol.asyncIterator]() { for (let i = 0; i < input.length; i += chunkSize) yield input.subarray(i, i + chunkSize); } },
              stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
              stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
            });
            assert.equal(result.exitCode, 1);
            assert.deepEqual(Buffer.concat(stdout), mode === "stdin" ? keepUtf16 ? input.subarray(2, 4) : Buffer.from("A") : Buffer.alloc(0));
            assert.equal(Buffer.concat(stderr).toString(), `${direction}: Invalid or incomplete multibyte or wide character\n${direction}: Skipping UTF-16 file ${mode === "stdin" ? "stdin" : "input"}, an UTF-16 conversion error occurred on line 1.\n`);
            assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), input);
            assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), "existing");
            assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString()).sort(), ["input", "output"]);
          });
        }
      }
    }
  }
}
