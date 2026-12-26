import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

test("soffice RTF Text export preserves paragraph separators without a fallback", async () => {
  const shell = new RustWasmBash({
    cwd: "/",
    forceNative: true,
    env: { LC_ALL: "C.UTF-8" },
    files: { "/sample.rtf": String.raw`{\rtf1\ansi \par First\par Second\par\par Last\par\par}` },
  });
  try {
    const result = await shell.exec("soffice --headless --convert-to txt:Text sample.rtf");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(shell._companion, null);
    assert.deepEqual(
      Buffer.from(await readFuseFile(shell.fs, "/sample.txt")),
      Buffer.from("\ufeff\nFirst\nSecond\n\nLast\n\n"),
    );
  } finally {
    await shell.dispose();
  }
});

// Recorded LibreOffice 24.2.7 and LibreOfficeDev 27.2 WASM output bytes.
const asciiRtf = String.raw`{\rtf1\ansi Hello from LibreOffice.\par Second paragraph.}`;
const encodedCommand = "soffice --headless --convert-to 'txt:Text (encoded):UTF8,CRLF' sample.rtf";
for (const [name, input, expected] of [
  ["ASCII", asciiRtf, "\ufeffHello from LibreOffice.\r\nSecond paragraph.\r\n"],
  ["Unicode", String.raw`{\rtf1\ansi\ansicpg1252 caf\'e9 \u937? \u8212? \u8220?quote\u8221?.}`, "\ufeffcafé Ω — “quote”.\r\n"],
]) test(`soffice encoded UTF8/CRLF matches reference bytes: ${name}`, async () => {
  const shell = new RustWasmBash({
    cwd: "/", forceNative: true, env: { LC_ALL: "C", LC_CTYPE: "", LANG: "" },
    files: { "/sample.rtf": input },
  });
  try {
    const result = await shell.exec(encodedCommand);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(shell._companion, null);
    assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, "/sample.txt")), Buffer.from(expected));
  } finally { await shell.dispose(); }
});

for (const options of ["UTF16,CRLF", "UTF8,invalid", "UTF8,CRLF,extra", ""]) {
  test(`soffice encoded text rejects unsupported options: ${options}`, async () => {
    const shell = new RustWasmBash({
      cwd: "/", forceNative: true, files: { "/sample.rtf": asciiRtf, "/sample.txt": "old" },
    });
    try {
      const result = await shell.exec(`soffice --convert-to 'txt:Text (encoded):${options}' sample.rtf`);
      assert.notEqual(result.exitCode, 0);
      assert.match(result.stderr, /unsupported Text \(encoded\) options/u);
      assert.equal(shell._companion, null);
      assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, "/sample.txt")), Buffer.from("old"));
    } finally { await shell.dispose(); }
  });
}

for (const maxOutputBytes of [42, 45, 46]) {
  test(`soffice counts encoded BOM and CRLF against output budget ${maxOutputBytes}`, async () => {
    const shell = new RustWasmBash({
      cwd: "/", forceNative: true, files: { "/sample.rtf": asciiRtf, "/sample.txt": "old" },
    });
    try {
      await assert.rejects(
        shell.exec(encodedCommand, { limits: { maxOutputBytes } }),
        { name: "ShellLimitError", limit: "maxOutputBytes" },
      );
      assert.equal(shell._companion, null);
      assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, "/sample.txt")), Buffer.from("old"));
    } finally { await shell.dispose(); }
  });
}

// Desktop LibreOffice Latin-1 bytes are the contract on Rust/WASM too.
for (const [name, input, unicode, latin] of [
  ["ASCII", asciiRtf, "Hello from LibreOffice.\nSecond paragraph.\n", "Hello from LibreOffice.\nSecond paragraph.\n"],
  ["Unicode", String.raw`{\rtf1\ansi\ansicpg1252 caf\'e9 \u937? \u8212? \u8220?quote\u8221?.}`, "café Ω — “quote”.\n", 'caf\xe9 ? - "quote".\n'],
]) for (const [env, filter, bom] of [
  [{ LC_ALL: "POSIX" }, "txt:Text", false],
  [{ LC_ALL: "C", LC_CTYPE: "C.UTF-8", LANG: "C.UTF-8" }, "txt:Text", false],
  [{ LC_ALL: "", LC_CTYPE: "C", LANG: "C.UTF-8" }, "txt:Text", false],
  [{ LC_ALL: "", LC_CTYPE: "", LANG: "C" }, "txt:Text", false],
  [{ LC_ALL: "C.UTF-8", LC_CTYPE: "C", LANG: "C" }, "txt:Text", true],
  [{ LC_ALL: "C" }, "txt:Text:UTF8,LF", true],
]) test(`soffice ordinary Text keeps locale precedence: ${JSON.stringify(env)} ${filter} ${name}`, async () => {
  const shell = new RustWasmBash({ cwd: "/", forceNative: true, env, files: { "/sample.rtf": input } });
  try {
    const result = await shell.exec(`soffice --convert-to ${filter} sample.rtf`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(shell._companion, null);
    assert.deepEqual(
      Buffer.from(await readFuseFile(shell.fs, "/sample.txt")),
      bom ? Buffer.from(`\ufeff${unicode}`) : Buffer.from(latin, "latin1"),
    );
  } finally { await shell.dispose(); }
});
