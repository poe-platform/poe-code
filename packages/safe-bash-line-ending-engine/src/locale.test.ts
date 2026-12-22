import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createLineEndingExecutor } from "./command.js";
import type { Direction, LineEndingLimits } from "./internal.js";

async function run(direction: Direction, input: Uint8Array, env: CommandContext["env"], args = ["-r"], fs = createMemoryFuseFileSystem(), limits: Partial<LineEndingLimits> = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createLineEndingExecutor(direction, { limits: { chunkSize: 1, ...limits } })({
    command: direction, args, fs, cwd: "/", env, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() { for (const byte of input) yield Uint8Array.of(byte); } },
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

// The documented Unix contract converts UTF-16 to the locale's codeset.
// These are literal encoding bytes, independent of the host's installed locales.
for (const [locale, text, bytes] of [
  ["en_US.ISO-8859-1", "café\u0080", [99, 97, 102, 0xe9, 0x80]],
  ["pl_PL.ISO-8859-2", "Ł", [0xa3]],
  ["de_DE.ISO-8859-15@euro", "€", [0xa4]],
  ["en_US.CP1252", "€", [0x80]],
  ["ru_RU.KOI8-R", "Я", [0xf1]],
  ["ja_JP.EUC-JP", "日本", [0xc6, 0xfc, 0xcb, 0xdc]],
  ["zh_CN.GB18030", "😀", [0x94, 0x39, 0xfc, 0x36]],
] as const) {
  for (const direction of ["dos2unix", "unix2dos"] as const) {
    test(`${direction} converts split UTF-16 to ${locale}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(`\ufeff${text}\r\n`, "utf16le");
      if (direction === "unix2dos") input.swap16();
      assert.deepEqual(await run(direction, input, { LANG: locale }, ["-r"], fs), {
        exitCode: 0, stdout: Buffer.from([...bytes, ...(direction === "unix2dos" ? [13, 10] : [10])]), stderr: "",
      });
    });
  }
}

test("locale precedence and published file diagnostics use the selected codeset", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Buffer.from("\ufeffé\n", "utf16le");
  await writeFuseFile(fs, "/input", input);
  assert.deepEqual(await run("unix2dos", input, { LC_ALL: "", LC_CTYPE: "en_US.ISO-8859-1", LANG: "C.UTF-8" }, ["-r", "-n", "input", "output"], fs), {
    exitCode: 0, stdout: Buffer.alloc(0), stderr: "unix2dos: converting UTF-16LE file input to ISO-8859-1 file output in DOS format...\n",
  });
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), input);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/output")), Buffer.from([0xe9, 13, 10]));
});

for (const locale of ["en_US.ISO-8859-1", "pl_PL.ISO-8859-2"]) for (const quiet of [false, true]) test(`unrepresentable ${locale} characters preserve files (quiet=${quiet})`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Buffer.from("\ufeffA€\n", "utf16le");
  await writeFuseFile(fs, "/input", input);
  await writeFuseFile(fs, "/output", Buffer.from("original"));
  assert.deepEqual(await run("unix2dos", input, { LC_ALL: locale }, ["-r", ...(quiet ? ["-q"] : []), "-n", "input", "output"], fs), {
    exitCode: quiet ? 0 : 1, stdout: Buffer.alloc(0),
    stderr: quiet ? "" : "unix2dos: Invalid or incomplete multibyte or wide character\nunix2dos: Skipping UTF-16 file input, an UTF-16 conversion error occurred on line 1.\n",
  });
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), input);
  assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), "original");
  assert.equal((await readFuseDirectory(fs, "/")).length, 2);
});

test("locale expansion still enforces the output byte limit before file publication", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Buffer.from("\ufeff😀\n", "utf16le");
  await writeFuseFile(fs, "/input", input);
  const result = await run("unix2dos", input, { LC_ALL: "zh_CN.GB18030" }, ["-r", "input"], fs, { maxOutputBytes: 3 });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "unix2dos: output bytes limit exceeded\n");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), input);
});

for (const locale of ["xx.invalid", "ja_JP.ISO-2022-JP", "en_US.UTF-16LE", "en_US.x-user-defined"]) {
  for (const direction of ["dos2unix", "unix2dos"] as const) {
    test(`${direction} rejects unsupported locale ${locale} without publishing files`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from("\ufeffA\r\n", "utf16le");
      await writeFuseFile(fs, "/input", input);
      await writeFuseFile(fs, "/output", Buffer.from("original"));
      const result = await run(direction, input, { LANG: locale }, ["-r", "-n", "input", "output"], fs);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout.length, 0);
      assert.ok(result.stderr.includes(`unsupported locale encoding: ${locale.split(".")[1]!.toUpperCase()}`));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), input);
      assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), "original");
      assert.equal((await readFuseDirectory(fs, "/")).length, 2);
    });
  }
}
