import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type ByteSource } from "safe-bash-contracts";
import { createSedCommand } from "./index.js";

// Recorded GNU sed 4.9 text bytes with LC_ALL=C; no native process runs in CI.
const cases = [
  ["hex", "\\x41", "41"], ["hex-short", "\\x4", "04"],
  ["octal", "\\o101", "41"], ["decimal", "\\d65", "41"],
  ["control", "\\cA", "01"], ["nul", "\\x00", "00"],
  ["raw-byte", "\\xFF", "ff"], ["lf", "\\n", "0a"],
  ["tab", "\\t", "09"], ["bell", "\\a", "07"],
  ["backspace", "\\b", "62"], ["formfeed", "\\f", "0c"],
  ["return", "\\r", "0d"], ["verticaltab", "\\v", "0b"],
  ["unknown", "\\q", "71"], ["backslash", "\\\\", "5c"],
  ["plain", "hello", "68656c6c6f"], ["unicode", "é😀", "c3a9f09f9880"],
  ["continued", "one\\\ntwo", "6f6e650a74776f"],
] as const;

function fragments(input: Uint8Array, size: number): ByteSource {
  return { async *[Symbol.asyncIterator]() {
    const buffer = new Uint8Array(size);
    for (let offset = 0; offset < input.length; offset += size) {
      yield new Uint8Array();
      const length = Math.min(size, input.length - offset);
      buffer.set(input.subarray(offset, offset + length));
      yield buffer.subarray(0, length);
    }
  } };
}

for (const command of ["a", "i", "c"]) {
  for (const [name, source, hex] of cases) {
    for (const mode of ["normal", "zero", "posix"]) {
      for (const route of ["inline", "file"]) {
        for (const size of [64, 2]) {
          test(`sed ${command} ${name}, ${mode}, ${route}, ${size}-byte fragments`, async t => {
            const fs = createMemoryFuseFileSystem();
            t.after(() => fs.destroy());
            const script = `${command}\\\n<${source}>`;
            const file = Buffer.from(`${script}\n`);
            if (route === "file") await writeFuseFile(fs, "/program.sed", file);
            const values = createCommandArguments([
              ...(mode === "zero" ? ["-z"] : mode === "posix" ? ["--posix"] : []),
              ...(route === "file" ? ["-f", "/program.sed"] : ["-e", script]),
            ]);
            const separator = mode === "zero" ? "00" : "0a";
            const inputHex = `726f77${separator}`;
            // GNU append always adds LF, while insert/change use the record separator.
            const textHex = `3c${hex}3e${command === "a" ? "0a" : separator}`;
            const expected = command === "a" ? inputHex + textHex
              : command === "i" ? textHex + inputHex : textHex;
            const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
            const result = await createSedCommand().execute({
              command: "sed", args: values.args, argumentValues: values,
              cwd: "/", env: { LC_ALL: "C" }, fs,
              stdin: fragments(Buffer.from(inputHex, "hex"), size),
              signal: new AbortController().signal,
              stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
              stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
            });
            assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
            assert.equal(Buffer.concat(stderr).length, 0);
            assert.equal(Buffer.concat(stdout).toString("hex"), expected);
            if (route === "file") assert.deepEqual(Buffer.from(await readFuseFile(fs, "/program.sed")), file);
          });
        }
      }
    }
  }
}
