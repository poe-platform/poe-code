import { mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, decodePdfString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

for (const route of ["command", "async", "sync"]) {
  it.each(["Lucía", "Zoë", "€ ‘(Zoë)\\", "漢"])(`encodes field text using the selected font (${route}): %s`, async value => {
    const doc = PdfDocument.create(), page = doc.addPage([160, 100]);
    const font = doc.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"), Encoding: cosName("WinAnsiEncoding") }));
    const field = doc.cos.allocateObject(cosDict({ FT: cosName("Tx"), T: cosString("firstName"), V: cosString("Lucía"), Subtype: cosName("Widget"), Rect: cosArray([10, 10, 150, 40].map(v => cosNumber(v))) }));
    dictSet(page.pageDict, "Annots", cosArray([field]));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([field]), DA: cosString("/F3 11 Tf"), DR: cosDict({ Font: cosDict({ F3: font }) }) }));
    const input = doc.save(), xfdf = new TextEncoder().encode(`<xfdf><fields><field name="firstName"><value>${value}</value></field></fields></xfdf>`);
    const args = ["in.pdf", "fill_form", "data.xfdf", "output", "out.pdf"], files = new Map([["in.pdf", input], ["data.xfdf", xfdf]]);
    const fs = createMemoryFuseFileSystem();
    let output: Uint8Array | undefined, exitCode: number;
    try {
      if (route === "command") {
        await mkdirFusePath(fs, "/scratch");
        for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
        const carrier = createCommandArguments(args);
        const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
          signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } });
        exitCode = result.exitCode;
        if (exitCode === 0) output = await readFuseFile(fs, "/out.pdf");
      } else {
        const result = await (route === "sync" ? runPdftkCliSync : runPdftkCli)(args, files);
        exitCode = result.exitCode; output = files.get("out.pdf");
      }
    } catch (error) {
      if (value !== "漢") throw error;
      expect(error).toMatchObject({ code: "E_CAPABILITY", message: 'Form font cannot encode "漢"' });
      expect(files.has("out.pdf")).toBe(false);
      if (route === "command") {
        await expect(statFusePath(fs, "/out.pdf")).rejects.toThrow();
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      }
      return;
    }
    expect(value).not.toBe("漢");
    expect(exitCode).toBe(0);
    const filled = PdfDocument.load(output!);
    const widget = filled.cos.resolveDict(filled.cos.resolveArray(dictGet(filled.getPage(0).pageDict, "Annots"))!.items[0])!;
    const stored = dictGet(widget, "V"); expect(stored?.kind).toBe("string");
    if (stored?.kind === "string") expect(decodePdfString(stored)).toBe(value);
    const normal = filled.cos.resolve(dictGet(filled.cos.resolveDict(dictGet(widget, "AP"))!, "N"));
    expect(normal?.kind).toBe("stream");
    if (normal?.kind === "stream") {
      const content = Buffer.from(normal.rawBytes).toString("ascii");
      expect(content).toContain(value === "Lucía" ? String.raw`Luc\355a` : String.raw`Zo\353`);
      expect(filled.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("")).toBe(value);
    }
  });
}
