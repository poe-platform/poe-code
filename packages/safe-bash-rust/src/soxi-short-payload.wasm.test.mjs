import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createRustWasmBash } from "./index.js";

const fixture = JSON.parse(readFileSync(new URL("../tests/fixtures/soxi-selectors.json", import.meta.url), "utf8"));
const input = Buffer.from(fixture.input, "base64");

// Recorded SoX 14.4.2+git20190427-4build4: retain the complete headers
// of the 128-frame WAV but truncate its PCM payload at byte 100.
// soxi -s returns exit 0, stdout "128\n", and empty stderr.
test("soxi reports declared WAV samples with a short payload through Rust-WASM", async () => {
  assert.equal(createHash("sha256").update(input).digest("hex"), fixture.sha256);
  const short = input.subarray(0, 100);
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files: { "/short.wav": short } });
  try {
    for (const command of ["soxi -s short.wav", "soxi -s - < short.wav", "sox --i -s short.wav"]) {
      const result = await shell.exec(command);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "128\n", ""], command);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, "/short.wav")), short);
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

test("WAV metadata requires complete headers and valid chunk bounds", async () => {
  const files = Object.fromEntries(Array.from({ length: 44 }, (_, length) => [`/short-${length}.wav`, input.subarray(0, length)]));
  for (const [name, offset, value] of [
    ["short-fmt", 16, 15],
    ["oversized-fmt", 16, 1024],
    ["data-outside-riff", 40, 258],
    ["unaligned-data", 40, 255],
    ["missing-data", 4, 28],
    ["zero-rate", 24, 0],
  ]) {
    const malformed = Buffer.from(input.subarray(0, 100));
    malformed.writeUInt32LE(value, offset);
    files[`/${name}.wav`] = malformed;
  }
  const missingFmt = Buffer.concat([input.subarray(0, 12), input.subarray(36, 100)]);
  missingFmt.writeUInt32LE(input.length - 8 - 24, 4);
  files["/missing-fmt.wav"] = missingFmt;
  const shortMetadata = Buffer.from(input.subarray(0, 100));
  shortMetadata.write("LIST", 36);
  files["/short-metadata.wav"] = shortMetadata;
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files });
  try {
    for (const name of Object.keys(files)) {
      for (const command of ["soxi -s", "sox --i -s", "soxi -e", "sox --i -e"]) {
        const result = await shell.exec(`${command} ${name}`);
        assert.equal(result.exitCode, 1, `${command} ${name}`);
        assert.equal(result.stdout, "", name);
        assert.match(result.stderr, /Unsupported audio container|Truncated binary input|WAV/, name);
      }
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

test("WAV metadata does not allocate declared samples and keeps input limits", async () => {
  const header = input.subarray(0, 44);
  const huge = Buffer.from(header);
  huge.writeUInt32LE(0x80000024, 4);
  huge.writeUInt32LE(0x80000000, 40);
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files: { "/header.wav": header, "/huge.wav": huge } });
  try {
    for (const [name, samples] of [["header.wav", 128], ["huge.wav", 1073741824]]) {
      for (const [flag, stdout] of [["-s", `${samples}\n`], ["-e", "Signed Integer PCM\n"]]) {
        const result = await shell.exec(`soxi ${flag} ${name}`, { limits: { maxInputBytes: 44, maxMemoryBytes: 4096 } });
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
      }
    }
    for (const flag of ["-s", "-e"]) {
      await assert.rejects(shell.exec(`soxi ${flag} header.wav`, { limits: { maxInputBytes: 43 } }),
        { name: "ShellLimitError", limit: "maxInputBytes" });
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

test("short WAV metadata inspection does not admit truncated PCM decoding", async () => {
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files: {
    "/short.wav": input.subarray(0, 100), "/full.wav": input,
  } });
  try {
    for (const command of ["sox short.wav -t raw -", "sox short.wav -t raw - vol 0.5"]) {
      const result = await shell.exec(command);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", "sox: Truncated binary input\n"], command);
    }
    const full = await shell.exec("sox full.wav -t raw -");
    assert.deepEqual([full.exitCode, full.stdout, full.stderr], [0, "\0".repeat(256), ""]);
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
