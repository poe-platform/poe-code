import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { runPdftkCliSync } from "./index.js";

it("fills a form using the pinned PDF engine's embedded composite font", () => {
  const doc = PdfDocument.load(readFileSync(new URL("../../pdf-ast/src/fixtures/mupdf-name-keyed-cff.pdf", import.meta.url)));
  const page = doc.getPage(0);
  const font = [...doc.cos.objects.values()].find(({ value }) => {
    const subtype = value.kind === "dict" ? dictGet(value, "Subtype") : undefined;
    return subtype?.kind === "name" && subtype.decoded === "Type0";
  })!.value;
  const field = doc.cos.allocateObject(cosDict({ FT: cosName("Tx"), T: cosString("name"), Subtype: cosName("Widget"), Rect: cosArray([10, 10, 200, 40].map(n => cosNumber(n))) }));
  page.setRawContentStream("");
  dictSet(page.pageDict, "Annots", cosArray([field]));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([field]), DA: cosString("/Custom 12 Tf"), DR: cosDict({ Font: cosDict({ Custom: font }) }) }));
  const files = new Map([["in.pdf", doc.save()], ["data.xfdf", new TextEncoder().encode('<xfdf><fields><field name="name"><value>CABIN 2048</value></field></fields></xfdf>')]]);
  const result = runPdftkCliSync(["in.pdf", "fill_form", "data.xfdf", "output", "out.pdf", "flatten"], files);
  expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  expect(PdfDocument.load(files.get("out.pdf")!).extractText().trim()).toBe("CABIN 2048");
});
