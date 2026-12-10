import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli } from "./index.js";

// LibreOffice core (MPL-2.0), sc/qa/unit/data/xls/pivottable_rowcolpage_field_filter.xls
// at 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573. Only the OBJ FtLbsData
// length at offset 21352 is normalized from ee1f to 1400 for parser compatibility.
const original = readFileSync(new URL("./fixtures/pivot-dates.xls", import.meta.url));
for (const narrow of [false, true]) test(`BIFF dates ${narrow ? "overflow narrow columns" : "fit measured columns at 11pt"} through both APIs`, async () => {
  const input = new Uint8Array(original);
  assert.equal(new DataView(input.buffer).getUint16(22437, true), 15 * 256);
  if (narrow) new DataView(input.buffer).setUint16(22437, 8 * 256, true);
  let reference: Uint8Array | undefined;
  for (const route of ["async", "command"]) {
    const files = new Map([["/input.xls", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xls", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.xls"];
    let stderr = "";
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    const pdf = PdfDocument.load(output);
    if (!narrow) assert.equal(pdf.pageCount, 3);
    const glyphs = pdf.getPage(1).evaluateDisplayList().glyphs;
    const text = glyphs.map(glyph => glyph.unicode).join("");
    for (const day of [6, 7, 8]) assert.equal(text.includes(`2016/ January ${day}/`), !narrow, text);
    assert.equal(text.includes("#"), narrow, text);
    assert.ok(glyphs.every(glyph => glyph.fontSize === 11));
    assert.deepEqual(route === "async" ? files.get("/input.xls") : await readFuseFile(fs, "/input.xls"), input);
    if (reference) assert.deepEqual(output, reference);
    reference = output;
  }
});
