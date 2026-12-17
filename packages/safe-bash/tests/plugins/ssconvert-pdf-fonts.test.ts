import assert from "node:assert/strict";
import test from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {Shell} from "../../src/shell/index.js";
import {createMemoryFuseFileSystem} from "../../src/fs/memory/index.js";
import {ssconvertCommands} from "../../src/commands/ssconvert/index.js";

test("published ssconvert embeds the requested default PDF font through the shell", async () => {
  const input = new TextEncoder().encode('<g:Workbook xmlns:g="http://www.gnumeric.org/v10.dtd"><g:Sheets><g:Sheet><g:Name>Font</g:Name><g:Styles><g:StyleRegion startRow="0" endRow="0" startCol="0" endCol="0"><g:Style><g:Font Bold="1" Italic="1">Serif</g:Font></g:Style></g:StyleRegion></g:Styles><g:Cells><g:Cell Row="0" Col="0" ValueType="60">Styled</g:Cell></g:Cells></g:Sheet></g:Sheets></g:Workbook>');
  const fs = createMemoryFuseFileSystem(), shell = new Shell({fs, cwd: "/"}).use(ssconvertCommands());
  try {
    await writeFuseFile(fs, "/input.gnumeric", input);
    const result = await shell.exec("ssconvert /input.gnumeric /output.pdf");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output.pdf"));
    assert.ok(pdf.extractText().includes("Styled"));
    const names = pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.fontName);
    assert.ok(names.some(name => name.startsWith("DejaVuSerif-BoldItalic-")), names.join(", "));
    assert.deepEqual(await readFuseFile(fs, "/input.gnumeric"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["input.gnumeric", "output.pdf"]);
  } finally {await shell.dispose(); await fs.destroy();}
});
