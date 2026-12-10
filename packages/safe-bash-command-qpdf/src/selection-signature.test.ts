import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet, dictDelete, decodePdfString } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

for (const route of ["command", "async", "sync", "copy"]) for (const type of ["Sig", "Tx", "Ch"]) for (const copies of [1, 3]) for (const parented of [false, true]) {
  it(`preserves selected form and signature identities: ${route}, type=${type}, copies=${copies}, parented=${parented}`, async () => {
    const signed = type === "Sig";
    const source = PdfDocument.create(), page = source.addPage([500, 500]);
    const root = source.cos.resolveDict(source.cos.rootRef)!;
    const signature = source.cos.allocateObject(cosDict({ Type: cosName("Sig"), Reference: cosArray(
      ["DocMDP", "FieldMDP"].map(method => cosDict({ TransformMethod: cosName(method), Data: source.cos.rootRef! }))
    ) }));
    const field = source.cos.allocateObject(cosDict({ Type: cosName("Annot"), Subtype: cosName("Widget"),
      FT: cosName(type), T: cosString("field"), V: signed ? signature : cosString("café 😀"),
      Rect: cosArray([0, 0, 0, 0].map(value => cosNumber(value))), P: page.ref }));
    if (type === "Ch") dictSet(source.cos.resolveDict(field)!, "Opt", source.cos.allocateObject(cosArray([cosString("café 😀"), cosString("changed")])));
    const resource = source.cos.allocateObject(cosDict({ Marker: cosString("shared resource") }));
    dictSet(page.pageDict, "Resources", resource);
    let fieldRoot = field;
    if (parented) {
      const widget = source.cos.resolveDict(field)!;
      fieldRoot = source.cos.allocateObject(cosDict({ T: cosString("parent"), Kids: cosArray([field]) }));
      const parent = source.cos.resolveDict(fieldRoot)!;
      for (const key of ["FT", "V", "Opt"]) {
        const value = dictGet(widget, key);
        if (value) { dictSet(parent, key, value); dictDelete(widget, key); }
      }
      dictDelete(widget, "T");
      dictSet(widget, "Parent", fieldRoot);
    }
    dictSet(page.pageDict, "Annots", source.cos.allocateObject(cosArray([field])));
    dictSet(root, "AcroForm", cosDict({ Fields: cosArray([fieldRoot]), ...(signed ? { SigFlags: cosNumber(3) } : {}) }));
    if (signed) dictSet(root, "Perms", cosDict({ DocMDP: signature }));
    const input = source.save(), args = ["in.pdf", "--pages", ".", Array(copies).fill("1").join(","), "--", "out.pdf"];
    let output: Uint8Array;
    if (route === "copy") {
      const target = PdfDocument.create(), pageMap = new Map();
      for (const step of target.copyPagesFromSteps(source, Array(copies).fill(0), { pageMap })) void step;
      for (const step of target.copyPagesFromSteps(source, [], { pageMap, copyCatalog: true })) void step;
      output = target.save();
    } else if (route === "command") {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } } });
      assert.equal(result.exitCode, 0); output = await readFuseFile(fs, "/out.pdf");
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } else {
      const files = new Map([["in.pdf", input]]);
      const result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
      assert.equal(result.exitCode, 0, result.stderr); output = files.get("out.pdf")!;
    }
    const doc = PdfDocument.load(output), catalog = doc.cos.resolveDict(doc.cos.rootRef)!;
    const form = doc.cos.resolveDict(dictGet(catalog, "AcroForm"))!;
    const fields = doc.cos.resolveArray(dictGet(form, "Fields"))!;
    assert.equal(fields.items.length, copies);
    const widgets = Array.from({ length: copies }, (_, index) => doc.cos.resolveArray(dictGet(doc.getPage(index).pageDict, "Annots"))!.items[0]!);
    assert.equal(new Set(widgets.map(widget => widget.kind === "ref" ? widget.objectNumber : widget)).size, copies);
    for (const [index, widget] of widgets.entries()) {
      const value = doc.cos.resolveDict(widget)!, fieldRoot = doc.cos.resolveDict(fields.items[index])!;
      const fieldValue = parented ? fieldRoot : value;
      assert.equal(doc.cos.resolve(dictGet(doc.getPage(index).pageDict, "Resources")), doc.cos.resolve(dictGet(doc.getPage(0).pageDict, "Resources")));
      if (type === "Ch") {
        const options = doc.cos.resolveArray(dictGet(fieldValue, "Opt"))!;
        assert.deepEqual(options.items.map(option => option.kind === "string" && decodePdfString(option)), ["café 😀", "changed"]);
      }
      assert.equal(doc.cos.resolve(dictGet(value, "P")), doc.getPage(index).pageDict);
      const name = doc.cos.resolve(dictGet(fieldRoot, "T"))!;
      assert.equal(name.kind === "string" && decodePdfString(name), `${parented ? "parent" : "field"}${index ? `+${index}` : ""}`);
      if (parented) {
        assert.equal(doc.cos.resolve(dictGet(value, "Parent")), doc.cos.resolve(fields.items[index]));
        assert.deepEqual(doc.cos.resolveArray(dictGet(fieldRoot, "Kids"))!.items.map(item => doc.cos.resolve(item)), [value]);
      }
      if (signed) assert.equal(doc.cos.resolve(dictGet(fieldValue, "V")), doc.cos.resolve(dictGet(doc.cos.resolveDict(fields.items[0])!, "V")));
    }
    const selected = doc.cos.resolveDict(fields.items[0])!;
    if (signed) {
      const value = dictGet(selected, "V"), perms = doc.cos.resolveDict(dictGet(catalog, "Perms"))!;
      assert.equal(doc.cos.resolve(value), doc.cos.resolve(dictGet(perms, "DocMDP")));
      const references = doc.cos.resolveArray(dictGet(doc.cos.resolveDict(value)!, "Reference"))!;
      assert.equal(references.items.length, 2);
      for (const reference of references.items) assert.equal(doc.cos.resolve(dictGet(doc.cos.resolveDict(reference)!, "Data")), catalog);
      const flags = doc.cos.resolve(dictGet(form, "SigFlags"));
      assert.equal(flags?.kind === "number" ? flags.value : undefined, 3);
    } else {
      assert.deepEqual((dictGet(selected, "V") as ReturnType<typeof cosString>).bytes, cosString("café 😀").bytes);
      assert.equal(dictGet(form, "SigFlags"), undefined);
      assert.equal(dictGet(catalog, "Perms"), undefined);
      const name = parented ? "parent" : "field";
      doc.setFormField(name, "changed");
      assert.equal(doc.getFormFields().find(field => field.name === name)?.value, "changed");
      if (copies > 1) assert.equal(doc.getFormFields().find(field => field.name === (parented ? "parent+1" : "field+1"))?.value, "café 😀");
    }
  });
}
