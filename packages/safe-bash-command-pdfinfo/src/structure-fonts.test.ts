import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, serializeCosDocument, cosArray, cosDict, cosName, cosNumber, cosStream, dictDelete, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createPdfinfoCommand, inspectPdfBytes, runPdfinfoCli } from "./index.js";

function taggedFontPdf(content: string, inherited = false): Uint8Array {
  const doc = PdfDocument.create(), page = doc.addPage();
  const cmap = (body: string) => doc.cos.allocateObject(cosStream(new TextEncoder().encode(body)));
  dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({
    F: cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"),
      ToUnicode: cmap("1 begincodespacerange <00> <ff> endcodespacerange 3 beginbfchar <01> <00e1> <02> <0020> <03> <00660069> endbfchar") }),
    G: cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"),
      Encoding: cosDict({ BaseEncoding: cosName("WinAnsiEncoding"), Differences: cosArray([cosNumber(1), cosName("Z")]) }) }),
    C: cosDict({ Type: cosName("Font"), Subtype: cosName("Type0"), BaseFont: cosName("TestCID"), Encoding: cosName("Identity-H"),
      DescendantFonts: cosArray([cosDict({ Subtype: cosName("CIDFontType2"), BaseFont: cosName("TestCID") })]),
      ToUnicode: cmap("1 begincodespacerange <0000> <ffff> endcodespacerange 2 beginbfchar <0001> <00e1> <0002> <d83dde42> endbfchar") }),
    A: cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica") }),
  }) }));
  if (inherited) {
    const parent = doc.cos.resolveDict(dictGet(page.pageDict, "Parent"))!;
    dictSet(parent, "Resources", dictGet(page.pageDict, "Resources")!);
    dictDelete(page.pageDict, "Resources");
  }
  page.setRawContentStream(content);
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "StructTreeRoot", cosDict({ K: cosDict({ S: cosName("P"), Pg: page.ref, K: cosNumber(0) }) }));
  return serializeCosDocument({ objects: [...doc.cos.objects.values()], rootRef: doc.cos.rootRef, trailer: doc.cos.trailer });
}

const cases = [
  { name: "embedded subset font codes", bytes: () => readFile(new URL("./fixtures/verapdf-tagged-portuguese.pdf", import.meta.url)), text: "Lang no Catálogo de Documentos" },
  { name: "literal whitespace and TJ sequencing", content: "/P << /MCID 0 >> BDC BT /F 12 Tf [<0201> 0 <0302> -150 <0102>] TJ ET EMC", text: " áfi  á " },
  { name: "font switches and quote operators", content: '/P << /MCID 0 >> BDC BT /F 12 Tf <01> Tj /G 12 Tf <01> \' /F 12 Tf 0 0 <03> " ET EMC', text: "áZfi" },
  { name: "font selected outside the MCID", content: "BT /F 12 Tf ET /P << /MCID 0 >> BDC BT <01> Tj ET EMC", text: "á" },
  { name: "font retained across marked content", content: "/P << /MCID 1 >> BDC BT /F 12 Tf ET EMC /P << /MCID 0 >> BDC BT <01> Tj ET EMC", text: "á" },
  { name: "graphics font restoration", content: "BT /F 12 Tf ET q BT /G 12 Tf ET Q /P << /MCID 0 >> BDC BT <01> Tj ET EMC", text: "á" },
  { name: "multibyte source codes and surrogate pairs", content: "/P << /MCID 0 >> BDC BT /C 12 Tf [<0001> 0 <0002>] TJ ET EMC", text: "á🙂" },
  { name: "inherited page fonts", inherited: true, content: "/P << /MCID 0 >> BDC BT /F 12 Tf <01> Tj ET EMC", text: "á" },
  { name: "ASCII font control", content: "/P << /MCID 0 >> BDC BT /A 12 Tf (Readable ASCII) Tj ET EMC", text: "Readable ASCII" },
];

for (const route of ["command", "buffered", "sync"] as const) {
  for (const example of cases) {
    it(`decodes ${example.name} in structure text (${route})`, async () => {
      const bytes = example.bytes ? await example.bytes() : taggedFontPdf(example.content!, example.inherited);
      const args = ["-struct-text", "in.pdf"];
      let stdout = "", stderr = "", exitCode: number;
      if (route === "command") {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/in.pdf", bytes);
        const result = await createPdfinfoCommand().execute({
          command: "pdfinfo", args, cwd: "/", env: {}, fs: fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
        });
        exitCode = result.exitCode;
        assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
      } else {
        ({ stdout, stderr, exitCode } = route === "sync"
          ? inspectPdfBytes(bytes, args)
          : await runPdfinfoCli(args, new Map([["in.pdf", bytes]])));
      }
      assert.equal(exitCode, 0);
      assert.equal(stderr, "");
      const payloads = stdout.split("\n").map(line => line.trimStart())
        .filter(line => line.startsWith('"')).map(line => line.slice(1, -1));
      assert.deepEqual(payloads, [example.text]);
    });
  }
}

it("preserves ordinary text extraction of the embedded subset font", async () => {
  const bytes = await cases[0]!.bytes!();
  assert.equal(PdfDocument.load(bytes).extractText().trim(), "Lang no Catálogo de Documentos");
});
