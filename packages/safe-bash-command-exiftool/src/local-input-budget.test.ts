import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createExiftoolCommand, editJpeg, editPng, inspectJpeg, inspectPng } from "./index.js";
import { fixture, jpegFrameScan, jpegRemovableMetadata } from "../tests/fixtures.js";

for (const [format, bytes, inspect, edit, tag] of [
  ["png", fixture("title"), inspectPng, editPng, "Title"],
  ["jpg", new Uint8Array([255, 216, ...jpegRemovableMetadata, ...jpegFrameScan]), inspectJpeg, editJpeg, "Comment"],
] as const) {
  for (const source of ["stdin", "file", "two files", "file and stdin", "argfile", "tag source"] as const) {
    for (const exact of [false, true]) {
      test(`${format} ${source} charges local input once (${exact ? "exact" : "exceeded"})`, async () => {
        const fs = createMemoryFuseFileSystem();
        const file = `image.${format}`;
        const second = `second.${format}`;
        await writeFuseFile(fs, "/" + file, bytes);
        await writeFuseFile(fs, "/" + second, bytes);
        const argfile = new TextEncoder().encode(`-${tag}\n${file}\n`);
        await writeFuseFile(fs, "/args", argfile);
        const doubled = source === "two files" || source === "file and stdin" || source === "tag source";
        const total = bytes.length * (doubled ? 2 : 1) + (source === "argfile" ? argfile.length : 0);
        const args = source === "argfile" ? ["-@", "args"]
          : source === "tag source" ? ["-tagsFromFile", second, `-${tag}`, "-o", "-", file]
          : [`-${tag}`, ...(source === "two files" ? [file, second] : source === "file and stdin" ? [file, "-"] : [source === "stdin" ? "-" : file])];
        const command = createExiftoolCommand({ limits: { maxInputBytes: total - (exact ? 0 : 1) } });
        const context: CommandContext = {
          command: command.name, args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
          stdin: (async function* () { yield bytes.subarray(0, 8); yield bytes.subarray(8); })(),
          stdout: { write: async () => {} }, stderr: { write: async () => {} },
          signal: new AbortController().signal,
        };
        if (exact) assert.equal((await command.execute(context)).exitCode, 0);
        else await assert.rejects(async () => command.execute(context), /ExifTool input budget exceeded/);
      });
    }
  }

  test(`${format} standalone readers and writers admit input and retain parsing budgets`, () => {
    const signal = new AbortController().signal;
    for (const run of [
      (limits: { maxInputBytes?: number; maxWork?: number; maxRetainedBytes?: number }) => inspect(bytes, { signal, ...limits }),
      (limits: { maxInputBytes?: number; maxWork?: number; maxRetainedBytes?: number }) => edit(bytes, [{ name: tag, operation: "set", value: "new" }], { signal, ...limits }),
    ]) {
      run({ maxInputBytes: bytes.length });
      assert.throws(() => run({ maxInputBytes: bytes.length - 1 }), /input budget exceeded/);
      assert.throws(() => run({ maxWork: bytes.length }), /work budget exceeded/);
      assert.throws(() => run({ maxRetainedBytes: bytes.length - 1 }), /retained budget exceeded/);
    }
  });
}
