import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { expect, it, vi } from "vitest";
import { createPdftkCommand, runPdftkCli } from "./index.js";

// Exercise the parser and command error boundary together before package publication.
vi.mock("@poe-code/pdf-ast", () => vi.importActual("../../pdf-ast/src/index.js"));

for (const retained of [false, true]) {
  it.each(["UTF-8", "UTF-8-BOM", "UTF-16LE", "UTF-16BE", "ISO-8859-1"])(`fills encoded XFDF atomically: %s (retained=${retained})`, async mode => {
    const doc = PdfDocument.create(), page = doc.addPage([300, 150]);
    page.drawText("Unrelated page content", { x: 10, y: 120, size: 12 });
    const fields = ["answer", "control"].map((name, index) => doc.cos.allocateObject(cosDict({
      Type: cosName("Annot"), Subtype: cosName("Widget"), FT: cosName("Tx"), T: cosString(name), V: cosString("OLD"),
      DA: cosString("/Helv 12 Tf 0 g"), Rect: cosArray([10, 10 + index * 40, 250, 40 + index * 40].map(v => cosNumber(v))),
    })));
    dictSet(page.pageDict, "Annots", cosArray(fields));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray(fields) }));
    const input = doc.save(), original = input.slice(), keep = new TextEncoder().encode("KEEP");
    const xml = `<?xml version="1.0" encoding="${mode.startsWith("UTF-16") ? "UTF-16" : mode === "UTF-8-BOM" ? "UTF-8" : mode}"?><xfdf><fields><field name="answer"><value>NEW</value></field><field name="control"><value>CHANGED</value></field></fields></xfdf>`;
    let data = new TextEncoder().encode((mode === "UTF-8-BOM" ? "\uFEFF" : "") + xml);
    if (mode.startsWith("UTF-16")) {
      const text = "\uFEFF" + xml; data = new Uint8Array(text.length * 2); const view = new DataView(data.buffer);
      for (let i = 0; i < text.length; i++) view.setUint16(i * 2, text.charCodeAt(i), mode === "UTF-16LE");
    }
    for (const destination of mode === "ISO-8859-1" ? ["out.pdf", "-"] : ["out.pdf"]) {
      const args = ["in.pdf", "fill_form", "data.xfdf", "output", destination];
      const files = new Map([["in.pdf", input], ["data.xfdf", data], ["out.pdf", keep]]);
      let exitCode: number, stderr = "", stdout = "", output: Uint8Array;
      if (retained) {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch");
        for (const [path, bytes] of files) await writeFuseFile(fs, "/" + path, bytes);
        const carrier = createCommandArguments(args);
        const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
        exitCode = result.exitCode;
        output = await readFuseFile(fs, "/out.pdf");
        expect(await readFuseFile(fs, "/in.pdf")).toEqual(original);
        expect(await readFuseFile(fs, "/data.xfdf")).toEqual(data);
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      } else {
        const result = await runPdftkCli(args, files);
        ({ exitCode, stderr, stdout } = result);
        expect(result.stdoutBytes).toBeUndefined();
        output = files.get("out.pdf")!;
        expect(files.get("in.pdf")).toEqual(original);
        expect(files.get("data.xfdf")).toEqual(data);
        expect(files.size).toBe(3);
      }
      expect(stdout).toBe("");
      if (mode === "ISO-8859-1") {
        expect(exitCode, stderr).toBe(1);
        expect(stderr).toContain("Unsupported XFDF encoding");
        expect(output).toEqual(keep);
      } else {
        expect(exitCode, stderr).toBe(0);
        const filled = PdfDocument.load(output);
        expect(filled.getFormFields().map(field => [field.name, field.value])).toEqual([["answer", "NEW"], ["control", "CHANGED"]]);
        const text = filled.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("");
        for (const value of ["Unrelated page content", "NEW", "CHANGED"]) expect(text).toContain(value);
        expect(filled.getPage(0).renderToBitmap({ scale: 1 }).data).not.toEqual(doc.getPage(0).renderToBitmap({ scale: 1 }).data);
      }
    }
  });
}
