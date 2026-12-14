import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, decodePdfString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

// Exercise the local appearance implementation through the public command.
vi.mock("@poe-code/pdf-ast", () => vi.importActual("../../pdf-ast/src/index.js"));

for (const backend of ["sync", "async", "command"]) for (const scope of ["widget", "field", "ancestor", "form"]) {
  it(`keeps nonstroking text paint independent of stroke (${backend}, ${scope})`, async () => {
    for (const fill of ["0.4 g", "1 0 0 rg", "0 1 1 0 k"]) for (const stroke of ["0 G", "0 1 0 RG", "1 0 0 0 K"]) for (const reverse of [false, true]) {
      const doc = PdfDocument.create(), page = doc.addPage([200, 100]);
      const font = cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica") });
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
      dictSet(owner, "DA", cosString(`/Helv 24 Tf ${reverse ? `${stroke} ${fill}` : `${fill} ${stroke}`}`));
      dictSet(owner, "DR", cosDict({ Font: cosDict({ Helv: fontRef }) }));
      dictSet(page.pageDict, "Annots", cosArray([widgetRef]));
      dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", form);
      dictSet(widget, "MK", cosDict({ BG: cosArray([cosNumber(1)]), BC: cosArray([cosNumber(0.2)]) }));
      dictSet(widget, "BS", cosDict({ W: cosNumber(1), S: cosName("S") }));
      const input = doc.save(), original = input.slice();
      const data = new TextEncoder().encode('%FDF-1.2\n1 0 obj << /FDF << /Fields [<< /T (name) /V (WWW TEST) >>] >> >> endobj');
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
      const actualOwner = scope === "form" ? cos.resolveDict(dictGet(cos.resolveDict(cos.rootRef)!, "AcroForm"))! : cos.resolveDict(scope === "widget" ? widgetRef : scope === "field" ? fieldRef : ancestorRef)!;
      const appearance = dictGet(actualOwner, "DA");
      if (appearance?.kind !== "string") throw new Error("missing default appearance");
      expect(decodePdfString(appearance)).toBe(`/Helv 24 Tf ${reverse ? `${stroke} ${fill}` : `${fill} ${stroke}`}`);
      const target = cos.resolveDict(cos.resolveArray(dictGet(filled.getPage(0).pageDict, "Annots"))!.items[0])!;
      const ap = cos.resolveDict(dictGet(target, "AP"))!, stream = cos.resolve(dictGet(ap, "N"))!;
      if (stream.kind !== "stream") throw new Error("missing appearance");
      const content = new TextDecoder().decode(cos.decodeStream(stream));
      expect(content).toContain(fill);
      expect(content).toContain("0.2 G");
      expect(filled.getFormFields()[0]!.value).toBe("WWW TEST");
      for (const combined of [false, true]) {
        const files = new Map([["in.pdf", combined ? input : output], ["data.fdf", data]]);
        const result = await runPdftkCli(["in.pdf", ...(combined ? ["fill_form", "data.fdf"] : []), "output", "flat.pdf", "flatten"], files);
        expect(result.exitCode, result.stderr).toBe(0);
        const flat = PdfDocument.load(files.get("flat.pdf")!);
        expect(flat.getFormFields()).toHaveLength(0);
        expect(flat.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("")).toContain("WWW TEST");
        if (backend === "sync" && scope === "widget" && fill === "1 0 0 rg" && stroke === "0 G" && !reverse) {
          expect(flat.getPage(0).renderToBitmap({ scale: 1 }).data).toEqual(filled.getPage(0).renderToBitmap({ scale: 1 }).data);
        }
      }
    }
  });
}
