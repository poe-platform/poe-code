import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createLineEndingExecutor } from "./command.js";

// dos2unix 7.5.x documents -q as suppressing warnings and errors and returning
// zero except for incorrect command-line options. Conversion still stops at an
// invalid character and must not publish a partially converted file.
// https://dos2unix.sourceforge.io/dos2unix/man1/dos2unix.htm
for (const [name, text, locale, diagnostic] of [
  ["missing high surrogate", "A\udc00", "C.UTF-8", "error: Invalid surrogate pair. Missing high surrogate."],
  ["missing low surrogate", "A\ud800B", "C.UTF-8", "error: Invalid surrogate pair. Missing low surrogate."],
  ["missing low surrogate at EOF", "A\ud800", "C.UTF-8", "error: Invalid surrogate pair. Missing low surrogate."],
  ["unrepresentable character", "Aé", "C", "Invalid or incomplete multibyte or wide character"],
] as const) {
  for (const mode of ["stdin", "stdout", "oldfile", "newfile"] as const) {
    for (const quiet of [false, true]) {
      test(`${name}: ${mode}, quiet=${quiet}`, async context => {
        const fs = createMemoryFuseFileSystem();
        context.after(() => fs.destroy());
        const input = Buffer.from(`\ufeff${text}`, "utf16le");
        await writeFuseFile(fs, "/input", input);
        await writeFuseFile(fs, "/output", Buffer.from("existing output"));
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        const result = await createLineEndingExecutor("dos2unix", { limits: { chunkSize: 1 } })({
          command: "dos2unix",
          args: [...(quiet ? ["-q"] : []), ...(mode === "stdin" ? [] : mode === "stdout" ? ["-O", "input"] : mode === "oldfile" ? ["input"] : ["-n", "input", "output"])],
          fs, cwd: "/", env: { LC_ALL: locale }, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() { for (const byte of input) yield Uint8Array.of(byte); } },
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        });
        assert.deepEqual({ ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() }, {
          exitCode: quiet ? 0 : 1,
          stdout: mode === "stdin" || mode === "stdout" ? "A" : "",
          stderr: quiet ? "" : `dos2unix: ${diagnostic}\ndos2unix: Skipping UTF-16 file ${mode === "stdin" ? "stdin" : "input"}, an UTF-16 conversion error occurred on line 1.\n`,
        });
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), input);
        assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), "existing output");
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString()).sort(), ["input", "output"]);
      });
    }
  }
}

for (const [name, input, args, limits, expected] of [
  ["valid UTF-16", Buffer.from("\ufeffA😀\r\n", "utf16le"), [], {}, { exitCode: 0, stdout: "A😀\n", stderr: "" }],
  ["binary input", Buffer.from("A\0"), [], {}, { exitCode: 0, stdout: "A", stderr: "" }],
  ["incomplete BOM", Buffer.from([0xef, 0xbb]), [], {}, { exitCode: 0, stdout: "", stderr: "" }],
  ["invalid options", Buffer.alloc(0), ["-c"], {}, { exitCode: 1, stdout: "", stderr: "dos2unix: option '-c' requires an argument\n" }],
  ["input limit", Buffer.from("ABC"), [], { maxInputBytes: 2 }, { exitCode: 1, stdout: "", stderr: "dos2unix: input bytes limit exceeded\n" }],
] as const) {
  test(`quiet mode preserves ${name} behavior`, async context => {
    const fs = createMemoryFuseFileSystem();
    context.after(() => fs.destroy());
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await createLineEndingExecutor("dos2unix", { limits })({
      command: "dos2unix", args: ["--quiet", ...args], fs, cwd: "/", env: { LC_ALL: "C.UTF-8" },
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield input; } },
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.deepEqual({ ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() }, expected);
  });
}
