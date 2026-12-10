import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictDelete, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli } from "./index.js";

for (const retained of [false, true]) {
  for (const flatten of [false, true]) {
    it.each(["solid", "child", "gray", "transparent", "zero-width", "no-border", "dashed", "underline", "beveled", "inset", "legacy"])(`preserves %s field decoration (retained=${retained}, flatten=${flatten})`, async mode => {
      const doc = PdfDocument.create(), page = doc.addPage([400, 120]);
      const widget = cosDict({
        Subtype: cosName("Widget"), Rect: cosArray([150, 30, 350, 50].map(v => cosNumber(v))),
        MK: doc.cos.allocateObject(cosDict({
          BG: cosArray((mode === "transparent" ? [] : mode === "gray" ? [0.8] : [0.8, 0.843, 1]).map(v => cosNumber(v))),
          BC: cosArray(mode === "no-border" ? [] : [cosNumber(0.1)]),
        })),
        BS: doc.cos.allocateObject(cosDict({ W: cosNumber(mode === "zero-width" ? 0 : 2), S: cosName(mode === "dashed" ? "D" : mode === "underline" ? "U" : mode === "beveled" ? "B" : mode === "inset" ? "I" : "S"), D: cosArray([cosNumber(4), cosNumber(4)]) })),
      });
      if (mode === "legacy") {
        dictDelete(widget, "BS");
        dictSet(widget, "Border", cosArray([0, 0, 2].map(v => cosNumber(v))));
      }
      const widgetRef = doc.cos.allocateObject(widget);
      const field = mode === "child" ? cosDict({ Kids: cosArray([widgetRef]) }) : widget;
      dictSet(field, "T", cosString("name")); dictSet(field, "FT", cosName("Tx")); dictSet(field, "V", cosString("John"));
      dictSet(field, "DA", cosString("/Helv 11 Tf 0 g"));
      const ref = mode === "child" ? doc.cos.allocateObject(field) : widgetRef;
      if (mode === "child") dictSet(widget, "Parent", ref);
      dictSet(page.pageDict, "Annots", cosArray([widgetRef]));
      dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([ref]) }));
      const input = doc.save(), data = new TextEncoder().encode('%FDF-1.2\n1 0 obj << /FDF << /Fields [<< /T (name) /V (Alice Smith) >>] >> >> endobj');
      const args = ["in.pdf", "fill_form", "data.fdf", "output", "out.pdf", ...(flatten ? ["flatten"] : [])];
      let output: Uint8Array;
      if (retained) {
        const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/data.fdf", data);
        const carrier = createCommandArguments(args); let stderr = "";
        const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
          signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
        expect(result.exitCode, stderr).toBe(0);
        output = await readFuseFile(fs, "/out.pdf"); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      } else {
        const files = new Map([["in.pdf", input], ["data.fdf", data]]);
        const result = await runPdftkCli(args, files); expect(result.exitCode, result.stderr).toBe(0); output = files.get("out.pdf")!;
      }
      const filled = PdfDocument.load(output), bitmap = filled.getPage(0).renderToBitmap({ scale: 1 });
      const pixel = (x: number, y: number) => Array.from(bitmap.data.slice((y * bitmap.width + x) * 4, (y * bitmap.width + x) * 4 + 3));
      const background = mode === "transparent" ? [255, 255, 255] : mode === "gray" ? [204, 204, 204] : [204, 215, 255];
      expect(pixel(320, 80)).toEqual(background);
      if (mode === "dashed") {
        const dark = Array.from({ length: 180 }, (_, i) => pixel(160 + i, 70)[0]!).filter(value => value < 100).length;
        expect(dark).toBeGreaterThan(50); expect(dark).toBeLessThan(130);
      } else {
        expect(pixel(150, 80)).toEqual(["zero-width", "no-border", "underline"].includes(mode) ? background : [26, 26, 26]);
      }
      if (mode === "underline") expect(pixel(320, 89)).toEqual([26, 26, 26]);
      if (mode === "beveled" || mode === "inset") {
        expect(pixel(320, 72)).toEqual(mode === "beveled" ? [255, 255, 255] : [128, 128, 128]);
        expect(pixel(320, 87)).toEqual(mode === "beveled" ? [102, 107, 128] : [191, 191, 191]);
      }
      expect(filled.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("")).toContain("Alice Smith");
      expect(filled.getFormFields()).toHaveLength(flatten ? 0 : 1);
    });
  }
}
