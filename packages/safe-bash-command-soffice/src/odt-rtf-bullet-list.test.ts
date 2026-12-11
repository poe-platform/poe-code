import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

for (const custom of [false, true]) it(`writes editable RTF bullets with source indentation and no literal prefix (${custom ? "custom" : "fixture"})`, async () => {
  const parts = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/odt-bullet-list.odt", import.meta.url))));
  let content = new TextDecoder().decode(parts.get("content.xml"));
  content = content.replace("</office:text>", "<text:p>After list</text:p></office:text>");
  if (custom) content = content.replaceAll("•", "–").replaceAll('0.25in', '24pt');
  parts.set("content.xml", new TextEncoder().encode(content));
  const input = createStoredZipArchive(Object.fromEntries(parts)), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "rtf", "/input.odt"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const rtf = new TextDecoder().decode(await readFuseFile(fs, "/input.rtf"));
    assert.ok(rtf.includes("{\\*\\listtable"), "semantic list definitions");
    assert.ok(rtf.includes("{\\*\\listoverridetable"), "list overrides");
    assert.ok(rtf.includes("\\levelnfc23"), "bullet numbering format");
    assert.ok(rtf.includes(custom ? "\\u8211?" : "\\u8226?"), "source bullet character");
    const paragraphs = rtf.split("{\\pard\\plain").slice(1);
    assert.equal(paragraphs.length, 3);
    for (const [index, text] of ["Alpha item", "Beta item"].entries()) {
      assert.ok(paragraphs[index]!.includes("\\ls1\\ilvl0"));
      assert.ok(paragraphs[index]!.includes(custom ? "\\li480\\fi-480" : "\\li360\\fi-360"));
      assert.ok(paragraphs[index]!.includes(text));
      assert.ok(!paragraphs[index]!.includes("\\u8226?\\tab"));
      assert.ok(!paragraphs[index]!.includes("\\u8211?\\tab"));
    }
    assert.ok(paragraphs[2]!.includes("After list"));
    assert.ok(!paragraphs[2]!.includes("\\ls"));
  } finally { await fs.destroy(); }
});

for (const mode of ["cancel", "output-limit", "input-limit"] as const) it(`keeps bullet source and previous RTF intact on ${mode}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-bullet-list.odt", import.meta.url)));
  const previous = new TextEncoder().encode("previous RTF"), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.rtf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "rtf", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : mode === "input-limit" ? {maxInputBytes: 1} : {},
      inputBudget: {check() { if (mode === "cancel") controller.abort(); }}, stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
  } finally { await fs.destroy(); }
});
