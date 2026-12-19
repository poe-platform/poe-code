import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFmpeg sample format listing: planar names end in p; byte-order
// names such as s16le describe raw containers, not sample formats.
const sampleFormats = [
  "name   depth", "u8        8 ", "s16      16 ", "s32      32 ",
  "flt      32 ", "dbl      64 ", "u8p       8 ", "s16p     16 ",
  "s32p     32 ", "fltp     32 ", "dblp     64 ", "s64      64 ", "s64p     64 ", ""
].join("\n");

for (const create of [createFfmpegCommand, createFfprobeCommand]) {
  test(`bundled ${create().name} lists sample formats without reading media`, async () => {
    const memory = createMemoryFuseFileSystem();
    let inputReads = 0;
    const fs = new Proxy(memory, { get(target, key) {
      if (key === "open" || key === "read") return () => {
        inputReads++;
        throw new Error("Introspection opened or read a file");
      };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    try {
      for (const args of [
        ["-sample_fmts"], ["-hide_banner", "-sample_fmts"],
        ["-hide_banner", "-formats"], ["-hide_banner", "-not-a-real-option"]
      ]) {
        const command = create();
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        const result = await command.execute({
          command: command.name, args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: { async *[Symbol.asyncIterator]() {
            inputReads++;
            yield new Uint8Array();
          } },
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
        });
        const output = Buffer.concat(stdout).toString();
        const errors = Buffer.concat(stderr).toString();
        assert.equal(inputReads, 0);
        if (args.includes("-not-a-real-option")) {
          assert.equal(result.exitCode, command.name === "ffmpeg" ? 8 : 1);
          assert.equal(output, "");
          assert.ok(errors.includes("not-a-real-option"), errors);
        } else {
          assert.equal(result.exitCode, 0, errors);
          if (args.includes("-sample_fmts")) assert.equal(output, sampleFormats);
          else {
            assert.ok(output.startsWith("Formats:\n"), output);
            assert.ok(output.includes("wav"), output);
          }
          if (command.name === "ffmpeg" && !args.includes("-hide_banner")) {
            assert.ok(errors.startsWith("ffmpeg version "), errors);
          } else assert.equal(errors, "");
        }
      }
    } finally {
      await memory.destroy();
    }
  });
}
