import { expect, it } from "vitest";
import { PdfDocument, cosArray, cosDict, cosStream, dictGet, dictSet } from "@poe-code/pdf-ast";
import { runPdftkCli } from "./index.js";

it("assembles XFA-bearing PDFs with the published PDF runtime", async () => {
  const source = PdfDocument.create(); source.addPage().drawText("Form page", { x: 10, y: 20 });
  dictSet(source.cos.resolveDict(source.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([]), XFA: source.cos.allocateObject(cosStream(new TextEncoder().encode('<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"/>'), { compress: false })) }));
  const input = source.save(), files = new Map([["in.pdf", input]]);
  expect(await runPdftkCli(["in.pdf", "cat", "1", "output", "out.pdf", "drop_xfa"], files))
    .toEqual({ exitCode: 0, stdout: "", stderr: "" });
  expect(files.get("in.pdf")).toEqual(input);
  const output = PdfDocument.load(files.get("out.pdf")!);
  expect(output.pageCount).toBe(1); expect(output.extractText().trim()).toBe("Form page");
  expect(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "AcroForm")).toBeUndefined();
});
