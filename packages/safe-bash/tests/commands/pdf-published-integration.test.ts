import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, decodeStreamObject, dictGet, dictSet } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, pdftkCommands, qpdfCommands } from "../../src/index.js";

test("published qpdf preserves independent annotations when duplicating then flattening rotation through Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(qpdfCommands());
  try {
    const input = PdfDocument.create();
    const page = input.addPage([300, 200]);
    page.setRotation(90);
    page.setRawContentStream("0 0 1 rg 100 20 40 25 re f\n");
    const paint = new TextEncoder().encode("1 0 0 rg 0 0 40 30 re f\n");
    const appearance = input.cos.allocateObject(cosStream(cosDict({
      Type: cosName("XObject"), Subtype: cosName("Form"),
      BBox: cosArray([0, 0, 40, 30].map(value => cosNumber(value))),
    }), paint));
    const square = input.cos.allocateObject(cosDict({
      Type: cosName("Annot"), Subtype: cosName("Square"), F: cosNumber(4),
      Rect: cosArray([20, 40, 60, 70].map(value => cosNumber(value))), AP: cosDict({ N: appearance }),
    }));
    const link = input.cos.allocateObject(cosDict({
      Type: cosName("Annot"), Subtype: cosName("Link"),
      Rect: cosArray([100, 100, 150, 120].map(value => cosNumber(value))),
      Dest: cosArray([page.ref, cosName("Fit")]),
    }));
    // /P is optional. Neither annotation has an owning-page reference.
    dictSet(page.dict, "Annots", input.cos.allocateObject(cosArray([square, link])));
    await writeFuseFile(fs, "/in.pdf", input.save());
    for (const command of [
      "qpdf /in.pdf --pages . 1,1,1 -- /duplicate.pdf",
      "qpdf /duplicate.pdf --flatten-rotation /out.pdf",
    ]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    const output = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
    assert.equal(output.getPageCount(), 3);
    const identities = new Set<number>();
    for (const result of output.getPages()) {
      assert.equal(result.getRotation(), 0);
      const annotations = output.cos.resolveArray(dictGet(result.dict, "Annots"))!;
      assert.equal(annotations.items.length, 2);
      for (const [index, ref] of annotations.items.entries()) {
        assert.equal(ref.kind, "ref");
        if (ref.kind !== "ref") throw new Error("Missing annotation reference");
        assert.ok(!identities.has(ref.objectNumber), "Each page must own independent annotations");
        identities.add(ref.objectNumber);
        const annotation = output.cos.resolveDict(ref)!;
        assert.equal(dictGet(annotation, "P"), undefined);
        assert.deepEqual(output.cos.resolveArray(dictGet(annotation, "Rect"))!.items.map(node => node.kind === "number" && node.value),
          index === 0 ? [40, 240, 70, 280] : [100, 150, 120, 200]);
        if (index === 1) {
          assert.partialDeepStrictEqual(output.cos.resolveArray(dictGet(annotation, "Dest"))!.items[0], {
            kind: "ref", objectNumber: output.getPage(0).ref.objectNumber, generationNumber: 0,
          });
        } else {
          const appearances = output.cos.resolveDict(dictGet(annotation, "AP"))!;
          const saved = output.cos.resolve(dictGet(appearances, "N"));
          assert.equal(saved?.kind, "stream");
          if (saved?.kind !== "stream") throw new Error("Missing square appearance");
          assert.deepEqual(decodeStreamObject(saved), paint);
          assert.deepEqual(output.cos.resolveArray(dictGet(saved.dict, "Matrix"))!.items.map(node => node.kind === "number" && node.value), [0, -1, 1, 0, 0, 300]);
        }
      }
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

for (const mode of ["overlay", "underlay"]) {
  test(`published qpdf respects unequal page UserUnits in ${mode} through Shell`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(qpdfCommands());
    try {
      const input = PdfDocument.create(), stamp = PdfDocument.create();
      const page = input.addPage([300, 200]);
      dictSet(page.dict, "UserUnit", cosNumber(3));
      const targetContent = "0 0 1 rg 10 10 20 20 re f";
      const stampContent = "0 1 0 rg 5 5 20 12 re f";
      page.setRawContentStream(targetContent);
      stamp.addPage([100, 80]).setRawContentStream(stampContent);
      await writeFuseFile(fs, "/in.pdf", input.save());
      await writeFuseFile(fs, "/stamp.pdf", stamp.save());
      const result = await shell.exec(`qpdf /in.pdf /out.pdf --${mode} /stamp.pdf --`);
      assert.equal(result.exitCode, 0, result.stderr);
      const output = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
      assert.partialDeepStrictEqual(dictGet(output.getPage(0).dict, "UserUnit"), { kind: "number", value: 3 });
      // Recorded native placement: physical stamp size is one third of target units.
      const target = "q\n0.33333 0 0 0.33333 0 0 cm\n/Fx0 Do\nQ\n";
      const placed = "q\n0.33333 0 0 0.33333 133.33333 86.66667 cm\n/Fx1 Do\nQ\n";
      assert.equal(Buffer.from(output.getPage(0).getRawContentStream()).toString(), mode === "overlay" ? target + placed : placed + target);
      const forms = output.cos.resolveDict(dictGet(output.getPage(0).getResourcesDict(), "XObject"))!;
      for (const [name, content] of [["Fx0", targetContent], ["Fx1", stampContent]]) {
        const form = output.cos.resolve(dictGet(forms, name!));
        assert.equal(form?.kind, "stream");
        if (form?.kind !== "stream") throw new Error("Missing page form");
        assert.equal(new TextDecoder().decode(decodeStreamObject(form)), content);
        if (name === "Fx0") assert.deepEqual(output.cos.resolveArray(dictGet(form.dict, "Matrix"))!.items.map(item => item.kind === "number" && item.value), [3, 0, 0, 3, 0, 0]);
      }
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}

test("published qpdf retains split labels, metadata and compressed page content through Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(qpdfCommands());
  try {
    const input = PdfDocument.create();
    input.setTitle("Split control");
    for (const text of ["First", "Second"]) input.addPage().drawText(text, { x: 20, y: 30 });
    dictSet(input.cos.resolveDict(input.cos.rootRef)!, "PageLabels", cosDict({ Nums: cosArray([
      cosNumber(0), cosDict({ S: cosName("D"), P: cosString("Part-"), St: cosNumber(7) }),
    ]) }));
    await writeFuseFile(fs, "/in.pdf", input.save());
    const compressed = await shell.exec("qpdf /in.pdf --stream-data=compress /compressed.pdf");
    assert.equal(compressed.exitCode, 0, compressed.stderr);
    const saved = PdfDocument.load(await readFuseFile(fs, "/compressed.pdf"));
    assert.equal(saved.getMetadata().title, "Split control");
    const stream = saved.cos.resolve(dictGet(saved.getPage(0).dict, "Contents"));
    assert.equal(stream?.kind, "stream");
    if (stream?.kind !== "stream") throw new Error("Missing page content");
    assert.partialDeepStrictEqual(dictGet(stream.dict, "Filter"), { kind: "name", decoded: "FlateDecode" });
    const split = await shell.exec("qpdf /compressed.pdf --split-pages /out.pdf");
    assert.equal(split.exitCode, 0, split.stderr);
    for (const [index, text] of ["First", "Second"].entries()) {
      const name = `/out-${index + 1}.pdf`;
      const output = PdfDocument.load(await readFuseFile(fs, name));
      assert.equal(output.getPageCount(), 1);
      assert.ok(output.extractText().includes(text));
      const report = await shell.exec(`qpdf ${name} --json --json-key=pages`);
      assert.equal(report.exitCode, 0, report.stderr);
      assert.deepEqual(JSON.parse(report.stdout).pages.map((page: { label: unknown }) => page.label), [
        { "/P": "u:Part-", "/S": "/D", "/St": 7 + index },
      ]);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

for (const [strength, revision, bits] of [["40bit", 2, 40], ["128bit", 3, 128]] as const) {
  test(`published pdftk preserves explicit ${strength} encryption through Shell`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(pdftkCommands());
    try {
      const input = PdfDocument.create();
      input.addPage().drawText("Protected", { x: 20, y: 30 });
      await writeFuseFile(fs, "/in.pdf", input.save());
      const result = await shell.exec(`pdftk /in.pdf output /out.pdf user_pw reader owner_pw owner encrypt_${strength}`);
      assert.equal(result.exitCode, 0, result.stderr);
      const bytes = await readFuseFile(fs, "/out.pdf");
      for (const password of ["reader", "owner"]) {
        const output = PdfDocument.load(bytes, { password });
        assert.equal(output.cos.encryption?.revision, revision);
        assert.equal(output.cos.encryption!.fileKey.length * 8, bits);
        assert.ok(output.extractText().includes("Protected"));
      }
      assert.throws(() => PdfDocument.load(bytes, { password: "wrong" }));
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}

test("published qpdf rotates widget appearances with the page through Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(qpdfCommands());
  try {
    const input = PdfDocument.create();
    const page = input.addPage({ width: 300, height: 200 });
    page.setRotation(90);
    const appearance = input.cos.allocateObject(cosStream(cosDict({
      Type: cosName("XObject"), Subtype: cosName("Form"),
      BBox: cosArray([0, 0, 80, 20].map(value => cosNumber(value))),
    }), new TextEncoder().encode("1 0 0 rg 0 0 60 10 re f\n")));
    const widget = input.cos.allocateObject(cosDict({
      Type: cosName("Annot"), Subtype: cosName("Widget"), FT: cosName("Tx"),
      T: cosString("name"), V: cosString("Keep me"), F: cosNumber(4),
      Rect: cosArray([150, 70, 230, 90].map(value => cosNumber(value))), AP: cosDict({ N: appearance }),
    }));
    dictSet(page.dict, "Annots", cosArray([widget]));
    dictSet(input.cos.resolveDict(input.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([widget]) }));
    await writeFuseFile(fs, "/in.pdf", input.save());
    const result = await shell.exec("qpdf /in.pdf --flatten-rotation /out.pdf");
    assert.equal(result.exitCode, 0, result.stderr);
    const output = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
    assert.equal(output.getPage(0).getRotation(), 0);
    const annotations = output.cos.resolve(dictGet(output.getPage(0).dict, "Annots"));
    assert.equal(annotations?.kind, "array");
    if (annotations?.kind !== "array") throw new Error("Missing widget");
    const field = output.cos.resolveDict(annotations.items[0])!;
    assert.partialDeepStrictEqual(dictGet(field, "Rect"), { kind: "array", items: [70, 70, 90, 150].map(value => ({ kind: "number", value })) });
    const appearances = output.cos.resolveDict(dictGet(field, "AP"))!;
    const saved = output.cos.resolve(dictGet(appearances, "N"));
    assert.equal(saved?.kind, "stream");
    if (saved?.kind !== "stream") throw new Error("Missing widget appearance");
    assert.partialDeepStrictEqual(dictGet(saved.dict, "Matrix"), { kind: "array", items: [0, -1, 1, 0, 0, 300].map(value => ({ kind: "number", value })) });
    assert.deepEqual(output.getFormFields(), input.getFormFields());
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("published qpdf splits tagged PDFs through Shell, including a group containing every page", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(qpdfCommands());
  try {
    const input = PdfDocument.create();
    for (const text of ["First", "Second"]) input.addPage().drawText(text, { x: 20, y: 30 });
    dictSet(input.cos.resolveDict(input.cos.rootRef)!, "StructTreeRoot",
      input.cos.allocateObject(cosDict({ Type: cosName("StructTreeRoot"), K: cosArray([]) })));
    const bytes = input.save();
    await writeFuseFile(fs, "/tagged.pdf", bytes);
    for (const group of [1, 2]) {
      const result = await shell.exec(`qpdf /tagged.pdf --split-pages=${group} /split.pdf`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      const names = group === 1 ? ["/split-1.pdf", "/split-2.pdf"] : ["/split-1-2.pdf"];
      for (const [index, name] of names.entries()) {
        const output = PdfDocument.load(await readFuseFile(fs, name));
        assert.equal(output.getPageCount(), group);
        const labels = ["First", "Second"];
        assert.deepEqual(output.getPages().map(page => page.extractText().trim()), group === 1 ? labels.slice(index, index + 1) : labels);
        assert.equal(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "StructTreeRoot"), undefined);
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/tagged.pdf"), bytes);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
