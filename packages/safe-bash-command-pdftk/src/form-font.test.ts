import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

for (const backend of ["sync", "async", "command"]) for (const scope of ["widget", "field", "ancestor", "form", "missing"]) {
  it(`preserves DA font resources (${backend}, ${scope})`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([200, 100]);
    const font = cosDict({ Type: cosName("Font"), Subtype: cosName("TrueType"), BaseFont: cosName("ArialMT"),
      Encoding: cosName("WinAnsiEncoding"), FirstChar: cosNumber(32), LastChar: cosNumber(126),
      Widths: cosArray(Array.from({ length: 95 }, () => cosNumber(556))),
      FontDescriptor: cosDict({ Type: cosName("FontDescriptor"), FontName: cosName("ArialMT"), Flags: cosNumber(32) }) });
    const fontRef = doc.cos.allocateObject(font);
    const field = cosDict({ FT: cosName("Tx"), T: cosString("name"), V: cosString("Before") });
    const fieldRef = doc.cos.allocateObject(field);
    const widget = cosDict({ Subtype: cosName("Widget"), Parent: fieldRef, Rect: cosArray([10, 10, 190, 40].map(v => cosNumber(v))) });
    const widgetRef = doc.cos.allocateObject(widget);
    dictSet(field, "Kids", cosArray([widgetRef]));
    const ancestor = cosDict({ Kids: cosArray([fieldRef]) });
    const ancestorRef = doc.cos.allocateObject(ancestor);
    dictSet(field, "Parent", ancestorRef);
    const form = cosDict({ Fields: cosArray([ancestorRef]) });
    const owner = scope === "widget" ? widget : scope === "field" ? field : scope === "ancestor" ? ancestor : form;
    dictSet(owner, "DA", cosString("0.2 0.3 0.4 rg /F3 11 Tf"));
    if (scope !== "missing") dictSet(owner, "DR", doc.cos.allocateObject(cosDict({ Font: doc.cos.allocateObject(cosDict({ F3: fontRef })) })));
    dictSet(page.pageDict, "Annots", cosArray([widgetRef]));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", form);
    const input = doc.save(), original = input.slice();
    const data = new TextEncoder().encode('%FDF-1.2\n1 0 obj << /FDF << /Fields [<< /T (name) /V (Zoe) >>] >> >> endobj');
    const args = ["in.pdf", "fill_form", "data.fdf", "output", "out.pdf"];
    let output: Uint8Array;
    if (backend === "command") {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/data.fdf", data);
      const carrier = createCommandArguments(args); let stderr = "";
      const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
      expect(result.exitCode, stderr).toBe(0); output = await readFuseFile(fs, "/out.pdf");
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } else {
      const files = new Map([["in.pdf", input], ["data.fdf", data]]);
      const result = await (backend === "sync" ? runPdftkCliSync : runPdftkCli)(args, files);
      expect(result.exitCode, result.stderr).toBe(0); output = files.get("out.pdf")!;
    }
    expect(input).toEqual(original);
    const filled = PdfDocument.load(output), cos = filled.cos;
    const target = cos.resolveDict(cos.resolveArray(dictGet(filled.getPage(0).pageDict, "Annots"))!.items[0])!;
    const ap = cos.resolveDict(dictGet(target, "AP"))!, stream = cos.resolve(dictGet(ap, "N"))!;
    if (stream.kind !== "stream") throw new Error("missing appearance");
    const resources = cos.resolveDict(dictGet(stream.dict, "Resources"))!;
    const fonts = cos.resolveDict(dictGet(resources, "Font"))!;
    const actual = cos.resolveDict(dictGet(fonts, "F1"))!;
    if (scope === "missing") expect(dictGet(actual, "BaseFont")).toMatchObject({ kind: "name", decoded: "Helvetica" });
    else {
      expect(dictGet(fonts, "F1")).toMatchObject({ kind: "ref", objectNumber: fontRef.objectNumber });
      expect(actual).toEqual(cos.resolveDict(fontRef));
    }
    const content = new TextDecoder().decode(cos.decodeStream(stream));
    expect(content).toContain("0.2 0.3 0.4 rg"); expect(content).toContain("/F1 11 Tf");
    expect(filled.getFormFields()[0]!.value).toBe("Zoe");
  });
}
