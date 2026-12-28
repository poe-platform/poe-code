import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFString } from "pdf-lib";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

async function fixture(prefix: string, count: number, style: string) {
  const pdf = await PDFDocument.create();
  for (let index = 1; index <= count; index++) {
    const page = pdf.addPage([200, 150]);
    page.drawText(`${prefix}${index}`);
  }
  if (style !== "absent") pdf.catalog.set(PDFName.of("PageLabels"), pdf.context.obj({ Nums: [0,
    style === "numbered" ? { S: "r", P: PDFString.of(`${prefix}-`) } : {},
  ] }));
  return pdf.save();
}

// Recorded QPDF 12.4.3 labels and page order, independently inspected with PyMuPDF.
const orders = [
  { name: "concat", flags: [], specs: [".", "1-z", "b.pdf", "1-z"], pages: ["A1", "A2", "A3", "B1", "B2"] },
  { name: "collate", flags: ["--collate"], specs: [".", "1-z", "b.pdf", "1-z"], pages: ["A1", "B1", "A2", "B2", "A3"] },
  { name: "groups", flags: ["--collate=2,1"], specs: [".", "1-z", "b.pdf", "1-z"], pages: ["A1", "A2", "B1", "A3", "B2"] },
  { name: "reverse", flags: [], specs: ["b.pdf", "2-1", ".", "3-1"], pages: ["B2", "B1", "A3", "A2", "A1"] },
];
for (const [a, b] of [["numbered", "absent"], ["absent", "numbered"], ["numbered", "numbered"], ["absent", "absent"], ["numbered", "blank"]] as const) {
  for (const order of orders) for (const route of ["command", "async", "sync"]) it(`preserves ${a}/${b} labels (${order.name}, ${route})`, async () => {
    const files = new Map([["a.pdf", await fixture("A", 3, a)], ["b.pdf", await fixture("B", 2, b)]]);
    const args = ["--deterministic-id", "a.pdf", ...order.flags, "--pages", ...order.specs, "--", "out.pdf"];
    let output: Uint8Array;
    if (route === "command") {
      const fs = createMemoryFuseFileSystem();
      try {
        await mkdirFusePath(fs, "/scratch");
        for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
        const carrier = createCommandArguments(args);
        const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier,
          cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
          stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
        assert.equal(result.exitCode, 0);
        output = await readFuseFile(fs, "/out.pdf");
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
        for (const [name, bytes] of files) assert.deepEqual(await readFuseFile(fs, `/${name}`), bytes);
      } finally { await fs.destroy(); }
    } else {
      const result = await (route === "async" ? runQpdfCli : runQpdfCliSync)(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, ""); assert.equal(result.stdout, "");
      output = files.get("out.pdf")!;
    }
    const pdf = await PDFDocument.load(output);
    const tree = pdf.catalog.lookupMaybe(PDFName.of("PageLabels"), PDFDict);
    if (a === "absent" && b === "absent") assert.equal(tree, undefined);
    else {
      assert.ok(tree);
      const nums = tree.lookup(PDFName.of("Nums"), PDFArray), labels: string[] = [];
      let range = 0;
      for (let page = 0; page < pdf.getPageCount(); page++) {
        while (range + 2 < nums.size() && nums.lookup(range + 2, PDFNumber).asNumber() <= page) range += 2;
        const first = nums.lookup(range, PDFNumber).asNumber(), label = nums.lookup(range + 1, PDFDict);
        const prefix = label.lookupMaybe(PDFName.of("P"), PDFString)?.decodeText() ?? "";
        const style = label.lookupMaybe(PDFName.of("S"), PDFName)?.decodeText();
        const number = (label.lookupMaybe(PDFName.of("St"), PDFNumber)?.asNumber() ?? 1) + page - first;
        labels.push(prefix + (style === "r" ? ["i", "ii", "iii"][number - 1] : style === "D" ? number : ""));
      }
      const expected = order.pages.map(page => (page[0] === "A" ? a : b) === "numbered" ? `${page[0]}-${["i", "ii", "iii"][Number(page[1]) - 1]}` : "");
      assert.deepEqual(labels, expected);
    }
    const { PdfDocument } = await import("@poe-code/pdf-ast");
    const document = PdfDocument.load(output);
    assert.deepEqual(document.getPages().map(page => page.extractText().trim()), order.pages);
  });
}
