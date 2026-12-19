import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {Shell} from "../../src/shell/index.js";
import {createMemoryFuseFileSystem} from "../../src/fs/memory/index.js";
import {sofficeCommands} from "../../src/commands/soffice/index.js";

test("bundled soffice evaluates body IF for PDF and preserves cached TXT", async () => {
  const input = new Uint8Array(await readFile(new URL("../../../safe-bash-command-soffice/src/fixtures/docx-odt-conditional-field/less-false-body-complex.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), shell = new Shell({fs}).use(sofficeCommands());
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const result = await shell.exec("soffice --convert-to pdf /source.docx && soffice --convert-to txt /source.docx");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const pdf = PdfDocument.load(await readFuseFile(fs, "/source.pdf"));
    assert.equal(pdf.pageCount, 2);
    assert.equal(pdf.getPage(0).extractText().trim(), "Decision: Rejected branch End.");
    assert.deepEqual(await readFuseFile(fs, "/source.txt"), new TextEncoder().encode("\ufeffDecision: Old result End.\nBody page two.\n"));
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await shell.dispose(); await fs.destroy();}
});
