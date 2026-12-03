import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

for (const route of ["command", "async", "sync", "copy"]) for (const signed of [true, false]) {
  it(`preserves selected form and signature identities: ${route}, signed=${signed}`, async () => {
    const source = PdfDocument.create(), page = source.addPage([500, 500]);
    const root = source.cos.resolveDict(source.cos.rootRef)!;
    const signature = source.cos.allocateObject(cosDict({ Type: cosName("Sig"), Reference: cosArray(
      ["DocMDP", "FieldMDP"].map(method => cosDict({ TransformMethod: cosName(method), Data: source.cos.rootRef! }))
    ) }));
    const field = source.cos.allocateObject(cosDict({ Type: cosName("Annot"), Subtype: cosName("Widget"),
      FT: cosName(signed ? "Sig" : "Tx"), T: cosString("field"), V: signed ? signature : cosString("value"),
      Rect: cosArray([0, 0, 0, 0].map(value => cosNumber(value))), P: page.ref }));
    dictSet(page.pageDict, "Annots", cosArray([field]));
    dictSet(root, "AcroForm", cosDict({ Fields: cosArray([field]), ...(signed ? { SigFlags: cosNumber(3) } : {}) }));
    if (signed) dictSet(root, "Perms", cosDict({ DocMDP: signature }));
    const input = source.save(), args = ["in.pdf", "--pages", ".", "1", "--", "out.pdf"];
    let output: Uint8Array;
    if (route === "copy") {
      const target = PdfDocument.create(), pageMap = new Map();
      for (const step of target.copyPagesFromSteps(source, [0], { pageMap })) void step;
      for (const step of target.copyPagesFromSteps(source, [], { pageMap, copyCatalog: true })) void step;
      output = target.save();
    } else if (route === "command") {
      const fs = createMemoryFileSystem(); await fs.mkdir("/scratch"); await fs.writeFile("/in.pdf", input);
      const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } } });
      assert.equal(result.exitCode, 0); output = await fs.readFile("/out.pdf");
      assert.deepEqual(await fs.readdir("/scratch"), []);
    } else {
      const files = new Map([["in.pdf", input]]);
      const result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
      assert.equal(result.exitCode, 0, result.stderr); output = files.get("out.pdf")!;
    }
    const doc = PdfDocument.load(output), catalog = doc.cos.resolveDict(doc.cos.rootRef)!;
    const form = doc.cos.resolveDict(dictGet(catalog, "AcroForm"))!;
    const fields = doc.cos.resolveArray(dictGet(form, "Fields"))!;
    assert.equal(fields.items.length, 1);
    assert.equal(doc.cos.resolve(doc.cos.resolveArray(dictGet(doc.getPage(0).pageDict, "Annots"))!.items[0]), doc.cos.resolve(fields.items[0]));
    const selected = doc.cos.resolveDict(fields.items[0])!;
    assert.equal(doc.cos.resolve(dictGet(selected, "P")), doc.getPage(0).pageDict);
    if (signed) {
      const value = dictGet(selected, "V"), perms = doc.cos.resolveDict(dictGet(catalog, "Perms"))!;
      assert.equal(doc.cos.resolve(value), doc.cos.resolve(dictGet(perms, "DocMDP")));
      const references = doc.cos.resolveArray(dictGet(doc.cos.resolveDict(value)!, "Reference"))!;
      assert.equal(references.items.length, 2);
      for (const reference of references.items) assert.equal(doc.cos.resolve(dictGet(doc.cos.resolveDict(reference)!, "Data")), catalog);
      const flags = doc.cos.resolve(dictGet(form, "SigFlags"));
      assert.equal(flags?.kind === "number" ? flags.value : undefined, 3);
    } else {
      assert.deepEqual((dictGet(selected, "V") as ReturnType<typeof cosString>).bytes, cosString("value").bytes);
      assert.equal(dictGet(form, "SigFlags"), undefined);
      assert.equal(dictGet(catalog, "Perms"), undefined);
    }
  });
}
