import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PDFArray, PDFBool, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRef} from "pdf-lib";
import {PdfDocument, dictGet, parseContentOperators} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/pdf-tag-default.json" with {type: "json"};

async function inspect(bytes: Uint8Array, tagged: boolean, expected: typeof reference.cases[number]) {
  const pdf = await PDFDocument.load(bytes), parsed = PdfDocument.load(bytes);
  assert.equal(pdf.getPageCount(), expected.pages.length);
  assert.equal(pdf.catalog.has(PDFName.of("StructTreeRoot")), tagged);
  assert.equal(pdf.catalog.has(PDFName.of("MarkInfo")), tagged);
  if (tagged) assert.equal(pdf.catalog.lookup(PDFName.of("MarkInfo"), PDFDict).lookup(PDFName.of("Marked"), PDFBool).asBoolean(), expected.marked);
  const rootRef = pdf.catalog.get(PDFName.of("StructTreeRoot"));
  const root = tagged ? pdf.context.lookup(rootRef, PDFDict) : undefined;
  const reachable = new Set<PDFRef>();
  function visit(ref: PDFRef, parent: PDFRef) {
    assert.equal(reachable.has(ref), false, "structure tree has no cycles or shared children");
    reachable.add(ref);
    const element = pdf.context.lookup(ref, PDFDict);
    assert.equal(element.get(PDFName.of("P")), parent);
    assert.ok(element.lookup(PDFName.of("S"), PDFName));
    const kids = element.lookup(PDFName.of("K"));
    for (const child of kids instanceof PDFArray ? kids.asArray() : [kids]) if (child instanceof PDFRef) visit(child, ref);
  }
  if (root) {
    assert.ok(rootRef instanceof PDFRef);
    assert.equal(root.lookup(PDFName.of("Type"), PDFName).decodeText(), "StructTreeRoot");
    const documentRef = root.lookup(PDFName.of("K"), PDFArray).get(0);
    assert.ok(documentRef instanceof PDFRef);
    assert.equal(pdf.context.lookup(documentRef, PDFDict).lookup(PDFName.of("S"), PDFName).decodeText(), "Document");
    visit(documentRef, rootRef);
  }
  const parents = root?.lookup(PDFName.of("ParentTree"), PDFDict).lookup(PDFName.of("Nums"), PDFArray);
  for (const [index, page] of pdf.getPages().entries()) {
    const content = parsed.getPage(index);
    assert.equal(content.extractText(), expected.pages[index]!.text);
    const mcids = [...parseContentOperators(content.getRawContentStream())].flatMap(command => {
      const properties = command.operands[1];
      const mcid = command.operator === "BDC" && properties?.kind === "dict" ? dictGet(properties, "MCID") : undefined;
      return mcid?.kind === "number" ? [mcid.value] : [];
    });
    // Link ownership can split a paragraph into more marked sequences.
    if (tagged) assert.ok(mcids.length >= expected.pages[index]!.mcids);
    else assert.equal(mcids.length, 0);
    assert.equal(new Set(mcids).size, mcids.length);
    if (!parents) { assert.equal(page.node.has(PDFName.of("StructParents")), false); continue; }
    const key = page.node.lookup(PDFName.of("StructParents"), PDFNumber).asNumber();
    let entries: PDFArray | undefined;
    for (let i = 0; i < parents.size(); i += 2) if (parents.lookup(i, PDFNumber).asNumber() === key) entries = parents.lookup(i + 1, PDFArray);
    assert.ok(entries);
    assert.equal(entries.size(), mcids.length);
    for (const mcid of mcids) {
      const ref: ReturnType<PDFArray["get"]> = entries.get(mcid);
      assert.ok(ref instanceof PDFRef && reachable.has(ref), "MCID belongs to a reachable structure element");
      const element: PDFDict = pdf.context.lookup(ref, PDFDict);
      assert.equal(element.get(PDFName.of("Pg")), page.ref);
      const kids = element.lookup(PDFName.of("K"));
      assert.ok((kids instanceof PDFArray ? kids.asArray() : [kids]).some(kid => kid instanceof PDFNumber && kid.asNumber() === mcid), "element points back to its marked content");
    }
  }
}

for (const expected of reference.cases) for (const route of expected.source.endsWith(".docx") ? ["command", "sync"] : ["command"]) {
  it(`uses the recorded empty-filter tag profile for ${expected.source} (${route})`, async t => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/pdf-relative-links/${expected.source}`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
    const source = `/${expected.source}`, target = `/output/${expected.source.slice(0, expected.source.lastIndexOf("."))}.pdf`;
    const formats = route === "sync" ? [[expected.format, expected.tagged], ["pdf", false]] as const : [
      [expected.format, expected.tagged], ["pdf:writer_pdf_Export:{ }", true],
      ["pdf", false], ["pdf:writer_pdf_Export", false],
      ['pdf:writer_pdf_Export:{"PageRange":"1"}', false],
      ['pdf:writer_pdf_Export:{"UseTaggedPDF":true}', true],
      ['pdf:writer_pdf_Export:{"UseTaggedPDF":false}', false],
      ['pdf:writer_pdf_Export:{"UseTaggedPDF":{"type":"boolean","value":"true"}}', true],
      ['pdf:writer_pdf_Export:{"UseTaggedPDF":{"type":"boolean","value":"false"}}', false],
      ['pdf:writer_pdf_Export:{"SelectPdfVersion":1,"UseTaggedPDF":false}', true]
    ] as const;
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, source, input);
      for (const [format, tagged] of formats) await t.test(format, async () => {
        const files = new Map([[source, input.slice()]]), args = ["--headless", "--convert-to", format, "--outdir", "/output", source];
        const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
          command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
          stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
        });
        assert.equal(result.exitCode, 0);
        assert.deepEqual(route === "sync" ? files.get(source) : await readFuseFile(fs, source), input);
        await inspect(route === "sync" ? files.get(target)! : await readFuseFile(fs, target), tagged, expected);
      });
    } finally {await fs.destroy();}
  });
}
