import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createLineEndingExecutor } from "./command.js";

// --error-binary was added in upstream 7.5.5; quiet mode still returns success.
for (const command of ["dos2unix", "unix2dos"] as const) {
  for (const [options, exitCode] of [
    [[], 0], [["--error-binary"], 1], [["--error-binary", "--no-error-binary"], 0],
    [["--no-error-binary", "--error-binary"], 1], [["--error-binary", "-q"], 0],
    [["--error-binary", "-f"], 0],
  ] as const) {
    test(`${command} binary file status ${options.join(" ") || "default"}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = Buffer.from("\0binary\r\n");
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      try {
        await writeFuseFile(fs, "/input", input);
        await writeFuseFile(fs, "/text", Buffer.from("text\r\n"));
        const result = await createLineEndingExecutor(command, {})({
          command, args: [...options, "input", "text"], fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { [Symbol.asyncIterator]() { throw new Error("must not read stdin"); } },
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        });
        assert.equal(result.exitCode, exitCode, Buffer.concat(stderr).toString());
        assert.equal(Buffer.concat(stdout).toString(), "");
        const flags: readonly string[] = options;
        const quiet = flags.includes("-q"), forced = flags.includes("-f");
        assert.equal(Buffer.concat(stderr).toString(), quiet ? "" :
          (forced ? `${command}: converting file input to ${command === "dos2unix" ? "Unix" : "DOS"} format...\n`
            : `${command}: Binary symbol 0x00 found at line 1\n${command}: Skipping binary file input\n`)
          + `${command}: converting file text to ${command === "dos2unix" ? "Unix" : "DOS"} format...\n`);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), forced && command === "dos2unix" ? Buffer.from("\0binary\n") : input);
        assert.equal(Buffer.from(await readFuseFile(fs, "/text")).toString(), command === "dos2unix" ? "text\n" : "text\r\n");
      } finally { await fs.destroy(); }
    });
  }
}

for (const mode of ["newfile", "stdout", "stdin"] as const) {
  test(`binary status controls preserve ${mode} output`, async () => {
    const fs = createMemoryFuseFileSystem();
    const stdout: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, "/input", Buffer.from("\0binary\r\n"));
      await writeFuseFile(fs, "/output", Buffer.from("original\n"));
      const result = await createLineEndingExecutor("dos2unix", {})({
        command: "dos2unix", args: mode === "newfile" ? ["--error-binary", "-n", "input", "output"]
          : mode === "stdout" ? ["--error-binary", "-O", "input"] : ["--no-error-binary"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() { yield Buffer.from("\0binary\r\n"); } },
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write() {} },
      });
      assert.equal(result.exitCode, 1);
      assert.equal(Buffer.concat(stdout).toString(), "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), "\0binary\r\n");
      assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), "original\n");
    } finally { await fs.destroy(); }
  });
}
