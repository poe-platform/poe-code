import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { runSofficeFileCli } from "./command.js";
import { runSofficeCli, runSofficeCliSync } from "./index.js";

// Recorded LibreOffice 24.2.7 and LibreOfficeDev 27.2 output, 2026-12-24.
const source = new TextEncoder().encode("{\\rtf1\\ansi Hello from LibreOffice.\\par Second paragraph.}");
const text = "Hello from LibreOffice.\nSecond paragraph.\n";

for (const sample of [
  { name: "ASCII", source, text, latin: text },
  { name: "Unicode", source: new TextEncoder().encode(String.raw`{\rtf1\ansi\ansicpg1252 caf\'e9 \u937? \u8212? \u8220?quote\u8221?.}`),
    text: "café Ω — “quote”.\n", latin: 'caf\xe9 ? - "quote".\n' }
]) for (const [name, env, bom, filter = "txt:Text"] of [
  ["C", { LC_ALL: "C" }, false],
  ["C.UTF-8", { LC_ALL: "C.UTF-8" }, true],
  ["LC_ALL precedence", { LC_ALL: "C", LC_CTYPE: "C.UTF-8", LANG: "C.UTF-8" }, false],
  ["LC_CTYPE precedence", { LC_ALL: "", LC_CTYPE: "C", LANG: "C.UTF-8" }, false],
  ["LANG fallback", { LANG: "C" }, false],
  ["POSIX", { LC_ALL: "POSIX" }, false],
  ["UTF-8 precedence", { LC_ALL: "C.UTF-8", LC_CTYPE: "C", LANG: "C" }, true],
  ["explicit UTF8", { LC_ALL: "C" }, true, "txt:Text:UTF8,LF"]
] as const) it(`Text export honors ${name} (${sample.name})`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/sample.rtf", sample.source);
  const result = await runSofficeFileCli(["--headless", "--convert-to", filter, "/sample.rtf"], {
    filesystem: fs, env, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/sample.txt")), bom
    ? Buffer.from("\uFEFF" + sample.text) : Buffer.from(sample.latin, "latin1"));
});

it("explicit Text (encoded) overrides the C locale", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/sample.rtf", source);
  const result = await runSofficeFileCli(["--convert-to", "txt:Text (encoded):UTF8,CRLF", "/sample.rtf"], {
    filesystem: fs, env: { LC_ALL: "C" }, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/sample.txt"), new TextEncoder().encode("\uFEFF" + text.replaceAll("\n", "\r\n")));
});

for (const api of ["sync", "async"] as const) for (const locale of ["C", "C.UTF-8"]) it(`${api} SDK accepts the export locale`, async () => {
  const files = new Map([["/sample.rtf", source]]), options = { env: { LC_ALL: locale } };
  const args = ["--convert-to", "txt:Text", "/sample.rtf"];
  const result = api === "sync" ? runSofficeCliSync(args, files, "/", options) : await runSofficeCli(args, files, "/", options);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/sample.txt"), new TextEncoder().encode((locale === "C" ? "" : "\uFEFF") + text));
});

it("file SDK forwards the locale through the HTML conversion fallback", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/sample.html", new TextEncoder().encode("<p>Hello</p>"));
  const result = await runSofficeFileCli(["--convert-to", "txt:Text", "/sample.html"], {
    filesystem: fs, env: { LC_ALL: "C" }, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/sample.txt"), new TextEncoder().encode("Hello\n"));
});

it("an explicit UTF-8 Text filter retains its signature under C", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/sample.rtf", source);
  const result = await runSofficeFileCli(["--convert-to", "txt:Text:UTF8,LF", "/sample.rtf"], {
    filesystem: fs, env: { LC_ALL: "C" }, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/sample.txt"), new TextEncoder().encode("\uFEFF" + text));
});
