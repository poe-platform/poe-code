import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, dictGet, parseContentOperators, serializeCosNodeBytes } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/pdf-empty-sidebar/wasm.json" with { type: "json" };

const inputs = {
  headings: new Uint8Array(await readFile(new URL("./fixtures/pdf-initial-page/input.docx", import.meta.url))),
  body: new Uint8Array(await readFile(new URL("./fixtures/pdf-empty-sidebar/body.docx", import.meta.url)))
};
function pages(pdf: PdfDocument) {
  return pdf.getPages().map(page => ({
    width: page.width, height: page.height,
    // Empty FilterData also enables accessibility tags; compare the drawing operations.
    content: [...parseContentOperators(page.getRawContentStream())]
      .filter(({operator}) => !["BDC", "BMC", "EMC"].includes(operator))
      .map(({operator, operands}) => ({operator, operands: operands.map(operand => serializeCosNodeBytes(operand))}))
  }));
}
for (const route of ["command", "sync"] as const) {
  for (const document of ["headings", "body"] as const) it(`matches recorded WASM empty sidebar defaults and repeated exports (${route}, ${document})`, async () => {
    const source = inputs[document], files = new Map([["/input.docx", source.slice()]]);
    const fs = createMemoryFuseFileSystem(), command = createSofficeCommand();
    let baseline: PdfDocument | undefined;
    try {
      await writeFuseFile(fs, "/input.docx", source);
      for (const sample of reference.cases.filter(sample => sample.document === document)) {
        assert.equal(createHash("sha256").update(source).digest("hex"), sample.inputSHA256);
        const args = ["--headless", "--convert-to", sample.convertFormat, "/input.docx"];
        let bytes: Uint8Array;
        if (route === "sync") {
          const result = runSofficeCliSync(args, files);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.deepEqual(files.get("/input.docx"), source);
          bytes = files.get("/input.pdf")!;
        } else {
          let diagnostic = "";
          const result = await command.execute({
            command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
            stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
          });
          assert.equal(result.exitCode, 0, diagnostic);
          assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
          assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
          bytes = await readFuseFile(fs, "/input.pdf");
        }
        const pdf = PdfDocument.load(bytes), catalog = pdf.cos.resolveDict(pdf.cos.rootRef)!;
        const mode = dictGet(catalog, "PageMode"), layout = dictGet(catalog, "PageLayout");
        assert.equal(mode?.kind === "name" ? "/" + mode.decoded : mode ?? null, sample.pageMode, sample.option);
        assert.equal(layout ?? null, sample.pageLayout, sample.option);
        assert.equal(pdf.pageCount, sample.pages);
        assert.deepEqual(pdf.getPages().map(page => page.extractText().trim()), sample.texts.map(text => text.trim()));
        baseline ??= pdf;
        assert.deepEqual(pages(pdf), pages(baseline));
        assert.deepEqual(pdf.getMetadata(), baseline.getMetadata());
      }
    } finally { await fs.destroy(); }
  });
}
it("keeps existing output and source intact when empty-filter export exceeds its budget", async () => {
  const fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("existing output");
  try {
    await writeFuseFile(fs, "/input.docx", inputs.headings);
    await writeFuseFile(fs, "/input.pdf", saved);
    await assert.rejects(() => runSofficeFileCli(["--convert-to", "pdf:writer_pdf_Export:{}", "/input.docx"], {
      filesystem: fs, limits: { maxOutputBytes: 1 }, stdout: { async write() {} }, stderr: { async write() {} }
    }), RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), inputs.headings);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
