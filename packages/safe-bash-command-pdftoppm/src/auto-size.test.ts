import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictSet, decodePng } from "@poe-code/pdf-ast";
import { createPdftotextCommand, runPdftotextCli, createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "safe-bash-command-pdftotext";
import { createPdftoppmCommand, runPdftoppmCli, runPdftoppmCliSync } from "./index.js";

function fixture(text: string, expectedSize?: number) {
  const doc = PdfDocument.create(), page = doc.addPage([160, 40]);
  const resources = cosDict({ Font: cosDict({ Helv: cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica") }) }) });
  const widget = cosDict({ Subtype: cosName("Widget"), FT: cosName("Tx"), V: cosString(text),
    Rect: cosArray([5, 5, 150.421, 25.774].map(n => cosNumber(n))),
    BS: cosDict({ W: cosNumber(1), S: cosName("S") }), DA: cosString("/Helv 0 Tf 0 g") });
  if (expectedSize !== undefined) dictSet(widget, "AP", cosDict({ N: doc.cos.allocateObject(cosStream(cosDict({
    BBox: cosArray([0, 0, 145.421, 20.774].map(n => cosNumber(n))), Resources: resources
  }), new TextEncoder().encode(`1 1 143.421 18.774 re W n BT /Helv ${expectedSize} Tf 3 ${20.774 / 2 - .4 * expectedSize} Td (${text}) Tj ET`))) }));
  dictSet(page.pageDict, "Annots", cosArray([doc.cos.allocateObject(widget)]));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ DR: resources }));
  return doc.save();
}

for (const route of ["command", "async", "sync"] as const)
  for (const [text, size] of [["Manual", 18], ["Manual".repeat(6), 7]] as const)
    it(`fits ${text.length} characters to the field through ${route} rendering and extraction`, async () => {
      const input = fixture(text), original = input.slice(), reference = fixture(text, size);
      const glyphs = PdfDocument.load(input).getPage(0).evaluateDisplayList().glyphs;
      expect(glyphs[0]!.fontSize).toBe(size);
      const expected = PdfDocument.load(reference).getPage(0);
      expect(glyphs.map(g => g.bbox)).toEqual(expected.evaluateDisplayList().glyphs.map(g => g.bbox));
      for (const format of ["raster", "xml", "text"] as const) {
        if (route === "sync" && format === "text") continue;
        const raster = format === "raster";
        const args = raster ? ["-png", "-r", "72", "/input.pdf", "/out"] : format === "text" ? ["-bbox", "/input.pdf", "/out.html"] : ["-xml", "/input.pdf", "/out.xml"];
        const files = new Map([["/input.pdf", input]]);
        let textOutput = "";
        let read = async (name: string) => files.get(name)!;
        if (route === "command") {
          const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
          const command = raster ? createPdftoppmCommand() : format === "text" ? createPdftotextCommand() : createPdftohtmlCommand();
          const carrier = createCommandArguments(args); let stderr = "";
          const result = await command.execute({ command: command.name, args: carrier.args, argumentValues: carrier,
            cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
          expect(result.exitCode, stderr).toBe(0);
          read = name => readFuseFile(fs, name);
        } else if (format === "text") {
          const result = await runPdftotextCli(args, files); expect(result.exitCode, result.stderr).toBe(0); textOutput = result.output;
        } else {
          const run = raster ? route === "sync" ? runPdftoppmCliSync : runPdftoppmCli : route === "sync" ? runPdftohtmlCliSync : runPdftohtmlCli;
          const result = await run(args, files); expect(result.exitCode, result.stderr).toBe(0);
        }
        if (raster) expect(decodePng(await read("/out-1.png")).data).toEqual(expected.renderToBitmap({ scale: 1 }).data);
        else {
          const referenceFiles = new Map([["/input.pdf", reference]]);
          if (format === "text") {
            const result = await runPdftotextCli(args, referenceFiles);
            expect(result.exitCode).toBe(0);
            expect(route === "command" ? new TextDecoder().decode(await read("/out.html")) : textOutput).toBe(result.output);
          } else {
            expect(runPdftohtmlCliSync(args, referenceFiles).exitCode).toBe(0);
            expect(await read("/out.xml")).toEqual(referenceFiles.get("/out.xml"));
          }
        }
        expect(await read("/input.pdf")).toEqual(original);
      }
    });
