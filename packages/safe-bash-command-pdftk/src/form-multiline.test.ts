import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

// Independent, pre-existing appearances model a 120 x 60 text box rotated into
// its widget rectangle. Filling must preserve the same visible pixels.
function form(text: string, rotation: number, fontSize: number, pageRotation: number): Uint8Array {
  const doc = PdfDocument.create(), page = doc.addPage([160, 160]);
  dictSet(page.pageDict, "Rotate", cosNumber(pageRotation));
  const vertical = rotation === 90 || rotation === 270;
  const matrix = rotation === 90 ? [0, 1, -1, 0, 60, 0]
    : rotation === 180 ? [-1, 0, 0, -1, 120, 60]
    : rotation === 270 ? [0, -1, 1, 0, 0, 120] : [1, 0, 0, 1, 0, 0];
  const font = doc.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Courier") }));
  // Courier AFM bounds [-250, 805] with a 2pt border, at 8pt and 18pt.
  const baseline = fontSize === 8 ? 51.56 : 43.51, leading = fontSize === 8 ? 8.44 : 18.99;
  const appearance = doc.cos.allocateObject(cosStream(new TextEncoder().encode(
    `q 0.8 0.843 1 rg 0 0 120 60 re f 0.3 G 2 w 1 1 118 58 re S Q BT /F1 ${fontSize} Tf 2 ${baseline} Td (${text.replaceAll("\n", `) Tj 0 -${leading} Td (`)}) Tj ET`
  ), { dict: cosDict({
    Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, 120, 60].map(v => cosNumber(v))),
    Matrix: cosArray(matrix.map(v => cosNumber(v))), Resources: cosDict({ Font: cosDict({ F1: font }) }),
  }) }));
  const widget = cosDict({
    Subtype: cosName("Widget"), Rect: cosArray((vertical ? [20, 20, 80, 140] : [20, 20, 140, 80]).map(v => cosNumber(v))),
    MK: doc.cos.allocateObject(cosDict({
      ...(rotation ? { R: doc.cos.allocateObject(cosNumber(rotation)) } : {}),
      BG: cosArray([0.8, 0.843, 1].map(v => cosNumber(v))), BC: cosArray([cosNumber(0.3)]),
    })),
    BS: cosDict({ W: cosNumber(2) }), AP: cosDict({ N: appearance }),
  });
  const widgetRef = doc.cos.allocateObject(widget);
  const field = vertical ? cosDict({ Kids: cosArray([widgetRef]) }) : widget;
  dictSet(field, "T", cosString("name")); dictSet(field, "FT", cosName("Tx")); dictSet(field, "V", cosString(text));
  dictSet(field, "DA", cosString(`/Courier ${fontSize} Tf 0 g`));
  dictSet(field, "Ff", cosNumber(4096));
  const fieldRef = vertical ? doc.cos.allocateObject(field) : widgetRef;
  if (vertical) dictSet(widget, "Parent", fieldRef);
  dictSet(page.pageDict, "Annots", cosArray([widgetRef]));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([fieldRef]) }));
  return doc.save();
}

for (const backend of ["sync", "async", "command"]) {
  for (const pageRotation of [0, 90]) {
    for (const fontSize of [8, 18]) {
      for (const text of ["Short", "First\nSecond"]) {
        it.each([0, 90, 180, 270])(`renders rotated %s text (backend=${backend}, page=${pageRotation}, font=${fontSize}, value=${text})`, async rotation => {
          const input = form("Before", rotation, fontSize, pageRotation);
          const data = new TextEncoder().encode(`%FDF-1.2\n1 0 obj << /FDF << /Fields [<< /T (name) /V (${text}) >>] >> >> endobj`);
          const args = ["in.pdf", "fill_form", "data.fdf", "output", "out.pdf"];
          let output: Uint8Array;
          if (backend === "command") {
            const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/data.fdf", data);
            const carrier = createCommandArguments(args); let stderr = "";
            const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
              signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
            expect(result.exitCode, stderr).toBe(0);
            output = await readFuseFile(fs, "/out.pdf"); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
          } else {
            const files = new Map([["in.pdf", input], ["data.fdf", data]]);
            const result = await (backend === "sync" ? runPdftkCliSync : runPdftkCli)(args, files); expect(result.exitCode, result.stderr).toBe(0); output = files.get("out.pdf")!;
          }
          const filled = PdfDocument.load(output), expected = PdfDocument.load(form(text, rotation, fontSize, pageRotation)).getPage(0).renderToBitmap({ scale: 2 });
          // Compare raster pixels, including every glyph, clipping, orientation,
          // alignment, background and border; extracted text alone misses this bug.
          expect(expected.data.filter((value, i) => i % 4 === 0 && value < 50).length).toBeGreaterThan(20);
          const actual = filled.getPage(0).renderToBitmap({ scale: 2 });
          expect(actual.data.every((value, i) => value === expected.data[i])).toBe(true);
          expect(filled.getFormFields()).toHaveLength(1);
          expect(filled.getFormFields()[0]!.value).toBe(text);
        });
      }
    }
  }
}
