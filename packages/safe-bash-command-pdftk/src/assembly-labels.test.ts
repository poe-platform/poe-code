import { expect, it } from "vitest";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictSet } from "@poe-code/pdf-ast";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFString } from "pdf-lib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

function document(offset: number, labels = true) {
  const doc = PdfDocument.create();
  for (let i = 0; i < 5; i++) doc.addPage({ width: 100 + offset + i, height: 200 });
  doc.setAuthor("Preserved author");
  if (labels) {
    const nums = [
      cosNumber(0), cosDict({ S: cosName("D"), P: cosString("A-"), St: cosNumber(3 + offset) }),
      cosNumber(1), cosDict({ S: cosName("r"), P: cosString("B-"), St: cosNumber(9 + offset) }),
      cosNumber(3), cosDict({ P: cosString("Appendix") }),
      cosNumber(4), cosDict({ S: cosName("A"), St: cosNumber(27 + offset) }),
    ];
    const child = doc.cos.allocateObject(cosDict({ Nums: cosArray(nums) }));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "PageLabels", cosDict({ Kids: cosArray([child]) }));
  }
  return doc.save();
}

const cases = [
  { name: "complete cat", operation: ["cat"], pages: [0, 1, 2, 3, 4, 10, 11, 12, 13, 14] },
  { name: "partial range", operation: ["cat", "A2-3"], pages: [1, 2] },
  { name: "reversal", operation: ["cat", "Aend-1"], pages: [4, 3, 2, 1, 0] },
  { name: "repeated occurrence", operation: ["cat", "A2", "A1", "A1"], pages: [1, 0, 0] },
  { name: "matching prefixes across inputs", operation: ["cat", "A2-3", "B2-3", "A3"], pages: [1, 2, 11, 12, 2] },
  { name: "shuffle", operation: ["shuffle", "A2-1", "B1-2"], pages: [1, 10, 0, 11] },
  { name: "unlabelled boundary", operation: ["cat", "A2", "C2-3", "B3"], pages: [1, 21, 22, 12] },
];

for (const api of ["retained", "sync", "async"] as const) {
  for (const sample of api === "async" ? cases.slice(3, 4) : cases) {
    it(`${api} preserves effective labels through ${sample.name}`, async () => {
      const files = new Map([["a.pdf", document(0)], ["b.pdf", document(10)], ["c.pdf", document(20, false)]]);
      const args = ["A=a.pdf", "B=b.pdf", ...(sample.name === "unlabelled boundary" ? ["C=c.pdf"] : []), ...sample.operation, "output", "out.pdf"];
      let output: Uint8Array;
      if (api === "retained") {
        const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
        for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
        const carrier = createCommandArguments(args); let stderr = "";
        const result = await createPdftkCommand().execute({
          command: "pdftk", args: carrier.args, argumentValues: carrier, fs, cwd: "/", env: { TMPDIR: "/scratch" },
          signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        expect(result.exitCode, stderr).toBe(0);
        output = await readFuseFile(fs, "/out.pdf");
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
        for (const [name, bytes] of files) expect(await readFuseFile(fs, `/${name}`)).toEqual(bytes);
      } else {
        const result = await (api === "sync" ? runPdftkCliSync(args, files) : runPdftkCli(args, files));
        expect(result.exitCode, result.stderr).toBe(0);
        output = files.get("out.pdf")!;
      }
      // An independent parser checks the number tree, not PDFtk's label report.
      const parsed = await PDFDocument.load(output);
      const tree = parsed.catalog.lookup(PDFName.of("PageLabels"), PDFDict);
      const nums = tree.lookup(PDFName.of("Nums"), PDFArray);
      const ranges: { index: number; style: string | undefined; prefix: string; start: number }[] = [];
      for (let i = 0; i < nums.size(); i += 2) {
        const index = nums.lookup(i, PDFNumber).asNumber(), label = nums.lookup(i + 1, PDFDict);
        expect(index).toBeGreaterThan(ranges.at(-1)?.index ?? -1);
        expect(index).toBeLessThan(sample.pages.length);
        ranges.push({ index, style: label.lookupMaybe(PDFName.of("S"), PDFName)?.decodeText(),
          prefix: label.lookupMaybe(PDFName.of("P"), PDFString)?.decodeText() ?? "",
          start: label.lookupMaybe(PDFName.of("St"), PDFNumber)?.asNumber() ?? 1 });
      }
      expect(ranges[0]?.index).toBe(0);
      for (const [index, source] of sample.pages.entries()) {
        const label = ranges.filter(range => range.index <= index).at(-1)!;
        const page = source % 10, offset = source - page;
        const expected = offset === 20 ? ["D", "", page + 1] : page === 0 ? ["D", "A-", 3 + offset]
          : page < 3 ? ["r", "B-", 8 + offset + page] : page === 3 ? [undefined, "Appendix", undefined] : ["A", "", 27 + offset];
        expect([label.style, label.prefix, label.style ? label.start + index - label.index : undefined]).toEqual(expected);
      }
      expect(parsed.getAuthor()).toBe("Preserved author");
      expect(parsed.getPages().map(page => page.getWidth())).toEqual(sample.pages.map(page => 100 + page));
    });
  }
}
