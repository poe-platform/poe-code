import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "../src/commands/soffice/index.js";

test("bundled soffice shapes PPTX combining accents and complete emoji sequences", async () => {
  const fs = createMemoryFuseFileSystem(), text = "Cafe\u0301 👩🏽‍🍳";
  const input = createStoredZipArchive({"ppt/slides/slide1.xml": new TextEncoder().encode(
    `<p:sld xmlns:p="p" xmlns:a="a"><p:sp><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:sld>`)});
  try {
    await writeFuseFile(fs, "/deck.pptx", input);
    let errors = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/deck.pptx"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {errors += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, errors);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/deck.pdf"));
    assert.equal(pdf.pageCount, 1);
    assert.ok(pdf.extractText().includes(text));
    assert.ok(pdf.getPage(0).evaluateDisplayList().glyphs.find(glyph => glyph.unicode === "👩🏽‍🍳")?.outline?.segments.length);
    assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
  } finally {await fs.destroy();}
});
