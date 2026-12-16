import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createLineEndingExecutor } from "./command.js";

async function run(env: CommandContext["env"], input: Uint8Array, args: string[] = [], fs = createMemoryFuseFileSystem()) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createLineEndingExecutor("dos2unix", { limits: { chunkSize: 1 } })({
    command: "dos2unix", args, fs, cwd: "/", env, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() { for (const byte of input) yield Uint8Array.of(byte); } },
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

// dos2unix's Unix contract converts UTF-16 to the active locale encoding.
// Include a surrogate pair split across one-byte chunks.
for (const locale of ["en_US.UTF-8", "de_DE.utf8", "sr_RS.UTF-8@latin", "C.UTF-8", "C.utf8"]) {
  for (const endian of ["le", "be"]) {
    test(`UTF-16${endian.toUpperCase()} converts to UTF-8 under ${locale}`, async () => {
      const input = Buffer.from("\ufeffé😀\r\n", "utf16le");
      if (endian === "be") input.swap16();
      assert.deepEqual(await run({ LC_ALL: locale }, input), {
        exitCode: 0, stdout: Buffer.from("é😀\n"), stderr: "",
      });
    });
  }
}

for (const env of [
  { LC_ALL: "en_US.UTF-8", LC_CTYPE: "C", LANG: "POSIX" },
  { LC_ALL: "", LC_CTYPE: "de_DE.utf8", LANG: "C" },
  { LC_ALL: "", LC_CTYPE: "", LANG: "en_US.UTF-8" },
]) {
  test(`UTF-8 locale precedence: ${JSON.stringify(env)}`, async () => {
    assert.deepEqual(await run(env, Buffer.from("\ufeffé\r\n", "utf16le")), {
      exitCode: 0, stdout: Buffer.from("é\n"), stderr: "",
    });
  });
}

for (const locale of ["C", "POSIX"]) {
  test(`${locale} still converts ASCII and rejects non-ASCII UTF-16`, async () => {
    const env = { LC_ALL: locale, LC_CTYPE: "en_US.UTF-8" };
    assert.deepEqual(await run(env, Buffer.from("\ufeffA\r\n", "utf16le")), {
      exitCode: 0, stdout: Buffer.from("A\n"), stderr: "",
    });
    const fs = createMemoryFuseFileSystem();
    try {
      const input = Buffer.from("\ufeffé\r\n", "utf16le");
      await writeFuseFile(fs, "/input", input);
      const result = await run(env, input, ["input"], fs);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout.length, 0);
      assert.ok(result.stderr.includes("Invalid or incomplete multibyte or wide character"));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), input);
    } finally { await fs.destroy(); }
  });
}

test("UTF-8 locale file conversion publishes UTF-8 bytes and reports the encoding", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = Buffer.from("\ufeffé😀\r\n", "utf16le");
    await writeFuseFile(fs, "/input", input);
    assert.deepEqual(await run({ LANG: "en_US.UTF-8" }, input, ["-n", "input", "output"], fs), {
      exitCode: 0, stdout: Buffer.alloc(0),
      stderr: "dos2unix: converting UTF-16LE file input to UTF-8 file output in Unix format...\n",
    });
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/output")), Buffer.from("é😀\n"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), input);
  } finally { await fs.destroy(); }
});

test("non-UTF-8 locales still reject transcoding but allow retained UTF-16 and byte input", async () => {
  const env = { LC_ALL: "en_US.ISO-8859-1" };
  const input = Buffer.from("\ufeffé\r\n", "utf16le");
  assert.deepEqual(await run(env, input), {
    exitCode: 1, stdout: Buffer.alloc(0),
    stderr: "dos2unix: UTF-16 conversion supports only C/POSIX and UTF-8 locales\n",
  });
  assert.deepEqual(await run(env, input, ["-u", "-r"]), {
    exitCode: 0, stdout: Buffer.from("é\n", "utf16le"), stderr: "",
  });
  assert.deepEqual(await run(env, Buffer.from("é\r\n")), {
    exitCode: 0, stdout: Buffer.from("é\n"), stderr: "",
  });
});
