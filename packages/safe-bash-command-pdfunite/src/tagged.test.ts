import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createPdfuniteCommand, runPdfuniteCli } from "./index.js";

for (const mode of ["retained", "buffered"]) for (const feature of ["plain", "IDTree", "Ref", "ID", "NS", "stream", "class", "XFA"]) it(`${mode} accepts ${feature} without merging the structure catalog`, async () => {
  const source = PdfDocument.create(), page = source.addPage([100, 100]);
  page.addLinkAnnotation({ rect: [10, 10, 40, 40], uri: "https://example.org" });
  const annotRef = source.cos.resolveArray(dictGet(page.pageDict, "Annots"))!.items[0]!;
  const root = source.cos.allocateObject(cosDict({}));
  const paragraph = source.cos.allocateObject(cosDict({ Type: cosName("StructElem"), S: cosName("P"), P: root, Pg: page.ref, K: cosNumber(0) }));
  const link = source.cos.allocateObject(cosDict({ Type: cosName("StructElem"), S: cosName("Link"), P: root, Pg: page.ref,
    K: cosDict({ Type: cosName("OBJR"), Pg: page.ref, Obj: annotRef }) }));
  const structure = cosDict({ Type: cosName("StructTreeRoot"), K: cosArray([paragraph, link]), ParentTree: cosDict({ Nums: cosArray([cosNumber(0), cosArray([paragraph]), cosNumber(1), link]) }), ParentTreeNextKey: cosNumber(2) });
  if (feature === "IDTree") dictSet(structure, "IDTree", cosDict({ Names: cosArray([cosString("p"), paragraph]) }));
  const element = source.cos.resolveDict(paragraph)!;
  if (feature === "Ref") dictSet(element, "Ref", cosArray([link]));
  if (feature === "ID" || feature === "IDTree") dictSet(element, "ID", cosString("p"));
  if (feature === "NS") dictSet(element, "NS", cosDict({ Type: cosName("Namespace"), NS: cosString("urn:example") }));
  if (feature === "stream") dictSet(element, "K", cosDict({ Type: cosName("MCR"), Pg: page.ref, MCID: cosNumber(0), Stm: source.cos.allocateObject(cosStream(new TextEncoder().encode("/P <</MCID 0>> BDC EMC"))) }));
  if (feature === "class") {
    dictSet(element, "C", cosName("paragraph"));
    dictSet(structure, "ClassMap", cosDict({ paragraph: cosDict({ O: cosName("Layout"), SpaceBefore: cosNumber(10) }) }));
  }
  if (feature === "XFA") dictSet(source.cos.resolveDict(source.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([]), XFA: source.cos.allocateObject(cosStream(new TextEncoder().encode("<xdp/>"))) }));
  source.cos.setObject(root.objectNumber, structure);
  dictSet(source.cos.resolveDict(source.cos.rootRef)!, "StructTreeRoot", root);
  dictSet(page.pageDict, "StructParents", cosNumber(0)); dictSet(source.cos.resolveDict(annotRef)!, "StructParent", cosNumber(1));
  dictSet(page.pageDict, "Contents", source.cos.allocateObject(cosStream(new TextEncoder().encode("/P <</MCID 0>> BDC 10 10 30 30 re f EMC"))));
  const input = source.save(), seed = new TextEncoder().encode("KEEP"), files = new Map([["in.pdf", input], ["out.pdf", seed]]);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/out.pdf", seed);
  const args = ["in.pdf", "in.pdf", "out.pdf"]; let stderr = "";
  try {
    const result = mode === "buffered" ? await runPdfuniteCli(args, files) : await createPdfuniteCommand().execute({ command: "pdfunite", args, fs, cwd: "/", env: { TMPDIR: "/scratch" },
      signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    if ("stderr" in result) stderr = result.stderr;
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const bytes = mode === "buffered" ? files.get("out.pdf")! : await readFuseFile(fs, "/out.pdf");
    const output = PdfDocument.load(bytes), catalog = output.cos.resolveDict(output.cos.rootRef)!;
    assert.equal(output.pageCount, 2);
    assert.equal(dictGet(catalog, "StructTreeRoot"), undefined);
    assert.equal(dictGet(catalog, "AcroForm"), undefined);
    for (const page of output.getPages()) assert.equal(output.cos.resolveArray(dictGet(page.pageDict, "Annots"))!.items.length, 1);
    assert.deepEqual(files.get("in.pdf"), input); assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } finally { await fs.destroy(); }
});
