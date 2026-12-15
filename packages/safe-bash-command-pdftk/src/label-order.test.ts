import { expect, it } from "vitest";
import { PdfDocument, cosArray, cosBool, cosDict, cosName, cosNumber, cosString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFString } from "pdf-lib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

const first = { index: 1, start: 1, prefix: "FIRST-" };
const second = { index: 2, start: 3, prefix: "N-" };
const decimal = { index: 1, start: 1, prefix: "" };
const old = { index: 1, start: 1, prefix: "A-" };
const third = { index: 3, start: 7, prefix: "THIRD-" };
const last = { index: 3, start: 9, prefix: "LAST-" };
const cases = [
  { name: "later page only", records: [second], expected: [decimal, second] },
  { name: "later sorted", records: [second, third], expected: [decimal, second, third] },
  { name: "later unordered repeated", records: [third, second, last], expected: [decimal, second, last] },
  { name: "explicit first page last", records: [third, second, first], expected: [first, second, third] },
  { name: "no label updates", records: [], expected: [old] },
  { name: "repeated unordered", records: [third, first, last], expected: [first, last] },
  { name: "unordered unique", records: [third, first], expected: [first, third] },
  { name: "repeated ascending", records: [first, third, last], expected: [first, last] },
  { name: "sorted unique", records: [first, third], expected: [first, third] },
];

for (const api of ["retained", "sync", "async"]) {
  // The SDK wrappers share one implementation; run its matrix once.
  for (const sample of api === "async" ? cases.slice(0, 1) : cases) {
    for (const operation of ["update_info", "update_info_utf8"]) {
      it(`${api} normalizes ${sample.name} labels in ${operation}`, async () => {
        const doc = PdfDocument.create();
        for (let i = 0; i < 4; i++) doc.addPage({ width: 100 + i, height: 200 + i });
        doc.setAuthor("Untouched");
        const info = doc.cos.resolveDict(doc.cos.infoRef)!;
        dictSet(info, "Count", cosNumber(42)); dictSet(info, "Flag", cosBool(true));
        const root = doc.cos.resolveDict(doc.cos.rootRef)!;
        const outlines = doc.cos.allocateObject(cosDict({}));
        const bookmark = doc.cos.allocateObject(cosDict({ Title: cosString("Untouched bookmark"), Parent: outlines, Dest: cosArray([doc.getPage(0).ref, cosName("Fit")]) }));
        dictSet(doc.cos.resolveDict(outlines)!, "First", bookmark); dictSet(doc.cos.resolveDict(outlines)!, "Last", bookmark); dictSet(doc.cos.resolveDict(outlines)!, "Count", cosNumber(1));
        dictSet(root, "Outlines", outlines);
        dictSet(root, "PageLabels", cosDict({ Nums: cosArray([cosNumber(0), cosDict({ S: cosName("D"), P: cosString("A-") })]) }));
        const input = doc.save();
        const data = new TextEncoder().encode(sample.records.map(label => [
          "PageLabelBegin", `PageLabelNewIndex: ${label.index}`, `PageLabelStart: ${label.start}`,
          `PageLabelPrefix: ${label.prefix}`, "PageLabelNumStyle: DecimalArabicNumerals",
        ].join("\n")).join("\n"));
        const args = ["in.pdf", operation, "info", "output", "out.pdf"];
        let output: Uint8Array;
        if (api === "retained") {
          const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
          await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/info", data);
          const carrier = createCommandArguments(args); let stderr = "";
          const result = await createPdftkCommand().execute({
            command: "pdftk", args: carrier.args, argumentValues: carrier, fs, cwd: "/", env: { TMPDIR: "/scratch" },
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          expect(result.exitCode, stderr).toBe(0);
          output = await readFuseFile(fs, "/out.pdf");
          expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
        } else {
          const files = new Map([["in.pdf", input], ["info", data]]);
          const result = await (api === "sync" ? runPdftkCliSync(args, files) : runPdftkCli(args, files));
          expect(result.exitCode, result.stderr).toBe(0);
          output = files.get("out.pdf")!;
        }
        // Inspect the raw number tree through an independent PDF parser.
        const parsed = await PDFDocument.load(output);
        const nums = parsed.catalog.lookup(PDFName.of("PageLabels"), PDFDict).lookup(PDFName.of("Nums"), PDFArray);
        expect(nums.size()).toBe(sample.expected.length * 2);
        for (const [i, label] of sample.expected.entries()) {
          expect(nums.lookup(i * 2, PDFNumber).asNumber()).toBe(label.index - 1);
          const value = nums.lookup(i * 2 + 1, PDFDict);
          expect(value.lookupMaybe(PDFName.of("St"), PDFNumber)?.asNumber() ?? 1).toBe(label.start);
          expect(value.lookupMaybe(PDFName.of("P"), PDFString)?.decodeText() ?? "").toBe(label.prefix);
          expect(value.lookup(PDFName.of("S"), PDFName).decodeText()).toBe("D");
        }
        const updated = PdfDocument.load(output);
        expect(updated.getMetadata().author).toBe("Untouched");
        const updatedInfo = updated.cos.resolveDict(updated.cos.infoRef)!;
        expect(dictGet(updatedInfo, "Count")).toMatchObject({ kind: "number", value: 42 });
        expect(dictGet(updatedInfo, "Flag")).toMatchObject({ kind: "boolean", value: true });
        expect(parsed.getPages().map(page => page.getSize())).toEqual([0, 1, 2, 3].map(i => ({ width: 100 + i, height: 200 + i })));
        const report = await runPdftkCli(["out.pdf", "dump_data_utf8"], new Map([["out.pdf", output]]));
        expect(report.stdout).toContain("BookmarkTitle: Untouched bookmark\nBookmarkLevel: 1\nBookmarkPageNumber: 1\n");
      });
    }
  }
}
