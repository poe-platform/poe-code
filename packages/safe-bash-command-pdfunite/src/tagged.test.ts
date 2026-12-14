import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createPdfuniteCommand, runPdfuniteCli } from "./index.js";

for (const mode of ["retained", "buffered"]) for (const unsupported of [false, true]) it(`${mode} merges tags with the installed library (unsupported=${unsupported})`, async () => {
  const source = PdfDocument.create(), page = source.addPage([100, 100]);
  page.addLinkAnnotation({ rect: [10, 10, 40, 40], uri: "https://example.org" });
  const annotRef = source.cos.resolveArray(dictGet(page.pageDict, "Annots"))!.items[0]!;
  const root = source.cos.allocateObject(cosDict({}));
  const paragraph = source.cos.allocateObject(cosDict({ Type: cosName("StructElem"), S: cosName("P"), P: root, Pg: page.ref, K: cosNumber(0) }));
  const link = source.cos.allocateObject(cosDict({ Type: cosName("StructElem"), S: cosName("Link"), P: root, Pg: page.ref,
    K: cosDict({ Type: cosName("OBJR"), Pg: page.ref, Obj: annotRef }) }));
  const structure = cosDict({ Type: cosName("StructTreeRoot"), K: cosArray([paragraph, link]), ParentTree: cosDict({ Nums: cosArray([cosNumber(0), cosArray([paragraph]), cosNumber(1), link]) }), ParentTreeNextKey: cosNumber(2) });
  if (unsupported) dictSet(structure, "IDTree", cosDict({ Names: cosArray([]) }));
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
    assert.equal(result.exitCode, unsupported ? 255 : 0, stderr);
    const bytes = mode === "buffered" ? files.get("out.pdf")! : await readFuseFile(fs, "/out.pdf");
    if (unsupported) {
      assert.match(stderr, /Cannot merge PDF structure: unsupported StructTreeRoot \/IDTree/); assert.deepEqual(bytes, seed);
    } else {
      const output = PdfDocument.load(bytes), catalog = output.cos.resolveDict(output.cos.rootRef)!;
      const root = output.cos.resolveDict(dictGet(catalog, "StructTreeRoot")); assert.ok(root);
      const kids = output.cos.resolveArray(dictGet(root, "K"))!.items; assert.equal(kids.length, 4);
      for (const [i, page] of output.getPages().entries()) {
        const key = dictGet(page.pageDict, "StructParents")!; assert.equal(key.kind, "number"); if (key.kind === "number") assert.equal(key.value, i * 2);
        const link = output.cos.resolveDict(kids[i * 2 + 1])!, objr = output.cos.resolveDict(dictGet(link, "K"))!;
        const annotation = output.cos.resolveArray(dictGet(page.pageDict, "Annots"))!.items[0]!, obj = dictGet(objr, "Obj")!;
        assert.equal(obj.kind, "ref"); assert.equal(annotation.kind, "ref"); if (obj.kind === "ref" && annotation.kind === "ref") assert.equal(obj.objectNumber, annotation.objectNumber);
      }
    }
    assert.deepEqual(files.get("in.pdf"), input); assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } finally { await fs.destroy(); }
});
