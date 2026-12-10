import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictSet, type PdfPlacedGlyph } from "../ast.js";

for (const encoded of [false, true]) {
  it.each([
    ["Adobe", "Japan1", undefined, ["H", "e", "", " ", "0︀", "逢󠄀"]],
    ["Adobe", "Japan1", `beginbfchar <${encoded ? "1029" : "0029"}> <00660069> endbfchar`, ["fi", "", "", "", "", ""]],
    ["Adobe", "Identity", "/Identity-H", encoded ? ["ဩ", "၆", "￿", "ခ", "ღ", "ᑭ"] : [")", "F", "￿", "\u0001", "æ", "ѭ"]],
    ["Adobe", "Identity", "/Identity-V", encoded ? ["ဩ", "၆", "￿", "ခ", "ღ", "ᑭ"] : [")", "F", "￿", "\u0001", "æ", "ѭ"]],
    ["Adobe", "Identity", "/Unknown", ["", "", "", "", "", ""]],
    ["Adobe", "Identity", undefined, ["", "", "", "", "", ""]],
    ["Unknown", "Japan1", undefined, ["", "", "", "", "", ""]],
  ] as const)(`uses only evidenced CID Unicode with embedded encoding ${encoded}: %s/%s/%s`, async (registry, ordering, toUnicode, expected) => {
    const original = PdfDocument.create(), page = original.addPage([200, 100]);
    const font = cosDict({
      Subtype: cosName("Type0"), BaseFont: cosName("Helvetica"),
      Encoding: encoded ? original.cos.allocateObject(cosStream(new TextEncoder().encode(
        "begincodespacerange <0000> <ffff> endcodespacerange begincidchar <1029> 41 <1046> 70 <ffff> 65535 <1001> 1 <10e6> 230 <146d> 1133 endcidchar"
      ))) : cosName("Identity-H"),
      DescendantFonts: cosArray([cosDict({ Subtype: cosName("CIDFontType0"), DW: cosNumber(600),
        CIDSystemInfo: original.cos.allocateObject(cosDict({ Registry: cosString(registry), Ordering: cosString(ordering), Supplement: cosNumber(4) })) })]),
      ...(toUnicode ? { ToUnicode: toUnicode.startsWith("/") ? cosName(toUnicode.slice(1)) : original.cos.allocateObject(cosStream(new TextEncoder().encode(
        `begincodespacerange <0000> <ffff> endcodespacerange ${toUnicode}`
      ))) } : {}),
    });
    dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F: original.cos.allocateObject(font) }) }));
    // The incomplete final code must not cause byte-wise Latin fallback.
    page.setRawContentStream(`BT /F 10 Tf 10 30 Td <${encoded ? "10291046ffff100110e6146d" : "00290046ffff000100e6046d"}00> Tj ET`);
    const bytes = original.save(), direct = PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs;
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", bytes);
    const source = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(source, { fs: fs, directory: "/scratch" });
    const storage = new PagedStorage({ fs: fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 2);
    try {
      const retained = (await document.pages().next()).value!, actual: PdfPlacedGlyph[] = [];
      for await (const event of retained.evaluateSteps({ fs: fs, directory: "/scratch" }, { pathStorage: storage })) {
        if (event.operation.kind === "glyph") actual.push(event.operation.value);
      }
      for (const glyphs of [direct, actual]) {
        expect(glyphs.map(g => g.unicode)).toEqual(expected);
        expect(glyphs.map(g => g.matrix[4])).toEqual([10, 16, 22, 28, 34, 40]);
      }
    } finally { await storage.close(); await document.close(); await source.close(); }
  });
}

it.each(["UniJIS-UTF16-H", "UniJIS-UTF16-V", "UniGB-UTF16-H", "UniGB-UTF16-V", "Unknown-UTF16-H"])("requires a known Unicode encoding: %s", encoding => {
  const document = PdfDocument.create(), page = document.addPage([200, 100]);
  const font = cosDict({ Subtype: cosName("Type0"), Encoding: cosName(encoding),
    DescendantFonts: cosArray([cosDict({ Subtype: cosName("CIDFontType0"),
      CIDSystemInfo: cosDict({ Registry: cosString("Adobe"), Ordering: cosString("Japan1") }) })]),
  });
  dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F: document.cos.allocateObject(font) }) }));
  page.setRawContentStream("BT /F 10 Tf 10 30 Td <3042d840dc00dc004100> Tj ET");
  const glyphs = PdfDocument.load(document.save()).getPage(0).evaluateDisplayList().glyphs;
  expect(glyphs.map(g => g.unicode)).toEqual(encoding === "Unknown-UTF16-H" ? ["", "", "", "", ""] : ["あ", "𠀀", "", "䄀"]);
});
